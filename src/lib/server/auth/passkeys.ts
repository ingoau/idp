// Passkeys via SimpleWebAuthn. Challenges are kept in memory for 5 minutes.
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type AuthenticatorTransport,
	type RegistrationResponseJSON
} from '@simplewebauthn/server';
import type { Runtime } from '../runtime.ts';
import type { Passkey } from '../db/schema.ts';
import { audit, type Actor } from '../services/audit.ts';
import { updateEnrolmentRequirement } from './enrolment.ts';

interface Pending {
	purpose: 'register' | 'authenticate';
	userId?: string;
	expires: number;
	uv: 'required' | 'preferred';
}

function challenges(rt: Runtime) {
	return rt.feature('webauthn.challenges', () => new Map<string, Pending>());
}

function remember(rt: Runtime, challenge: string, p: Pending) {
	const m = challenges(rt);
	const now = Date.now();
	for (const [k, v] of m) if (v.expires < now) m.delete(k);
	m.set(challenge, p);
}

function take(rt: Runtime, clientDataJSON: string): (Pending & { challenge: string }) | null {
	try {
		const data = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
		const p = challenges(rt).get(data.challenge);
		if (!p || p.expires < Date.now()) return null;
		challenges(rt).delete(data.challenge);
		return { ...p, challenge: data.challenge };
	} catch {
		return null;
	}
}

export function expectedOrigins(rt: Runtime): string[] {
	const c = rt.config;
	const urls = [c.url, c.nextUrl, ...c.previousUrls].filter(Boolean) as string[];
	return [...new Set(urls.map((u) => new URL(u).origin))];
}

/** Names for well-known authenticators, by AAGUID. */
const AAGUIDS: Record<string, string> = {
	'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
	'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain',
	'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
	'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
	'08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
	'9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
	'6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
	'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
	'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
	'531126d6-e717-415c-9320-3d9aa6981239': 'Dashlane',
	'b84e4048-15dc-4dd0-8640-f4f60813c8af': 'NordPass',
	'0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6': 'Keeper',
	'cb69481e-8ff7-4039-93ec-0a2729a154a8': 'YubiKey 5',
	'ee882879-721c-4913-9775-3dfcce97072a': 'YubiKey 5',
	'fa2b99dc-9e39-4257-8f92-4a30d23c4118': 'YubiKey 5',
	'2fc0579f-8113-47ea-b116-bb5a8db9202a': 'YubiKey 5 NFC',
	'c5ef55ff-ad9a-4b9f-b580-adebafe026d0': 'YubiKey 5Ci',
	'a4e9fc6d-4cbe-4758-b8ba-37598bb5bbaa': 'Security Key by Yubico'
};

export function providerName(aaguid: string | null | undefined): string | null {
	if (!aaguid || /^0+(-0+)*$/.test(aaguid)) return null;
	return AAGUIDS[aaguid] ?? null;
}

export function defaultPasskeyName(aaguid: string | null, ua: string | null | undefined): string {
	const p = providerName(aaguid);
	if (p && !/iCloud|Google|Chrome|Windows/.test(p)) return p;
	if (ua) {
		if (/iPhone/.test(ua)) return 'iPhone';
		if (/iPad/.test(ua)) return 'iPad';
		if (/Android/.test(ua)) return 'Android phone';
		if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
		if (/Windows/.test(ua)) return 'Windows PC';
		if (/Linux/.test(ua)) return 'Linux computer';
	}
	return p ?? 'Passkey';
}

export async function registrationOptions(
	rt: Runtime,
	user: { id: string; username: string; name: string },
	opts: { uv?: 'required' | 'preferred' } = {}
) {
	const existing = await rt.db
		.selectFrom('passkeys')
		.select(['id', 'transports'])
		.where('user_id', '=', user.id)
		.execute();
	const uv = opts.uv ?? 'preferred';
	const options = await generateRegistrationOptions({
		rpName: rt.config.branding.name,
		rpID: rt.config.rpId,
		userName: user.username,
		userDisplayName: user.name,
		userID: new TextEncoder().encode(user.id),
		attestationType: 'none',
		excludeCredentials: existing.map((k) => ({
			id: k.id,
			transports: k.transports ? JSON.parse(k.transports) : undefined
		})),
		authenticatorSelection: { residentKey: 'required', userVerification: uv }
	});
	remember(rt, options.challenge, {
		purpose: 'register',
		userId: user.id,
		expires: Date.now() + 5 * 60e3,
		uv
	});
	return options;
}

export class PasskeyError extends Error {}

export async function finishRegistration(
	rt: Runtime,
	userId: string,
	response: RegistrationResponseJSON,
	meta: { name?: string; userAgent?: string | null; actor?: Actor }
): Promise<Passkey> {
	const pending = take(rt, response.response.clientDataJSON);
	if (!pending || pending.purpose !== 'register' || pending.userId !== userId)
		throw new PasskeyError('That took too long. Try again.');
	const v = await verifyRegistrationResponse({
		response,
		expectedChallenge: pending.challenge,
		expectedOrigin: expectedOrigins(rt),
		expectedRPID: rt.config.rpId,
		requireUserVerification: pending.uv === 'required'
	});
	if (!v.verified || !v.registrationInfo)
		throw new PasskeyError('Your device’s answer didn’t check out. Try again.');
	const info = v.registrationInfo;
	const row: Passkey = {
		id: info.credential.id,
		user_id: userId,
		public_key: info.credential.publicKey,
		counter: info.credential.counter,
		transports: JSON.stringify(response.response.transports ?? []),
		name: meta.name || defaultPasskeyName(info.aaguid, meta.userAgent),
		aaguid: info.aaguid,
		device_type: info.credentialDeviceType,
		backed_up: info.credentialBackedUp ? 1 : 0,
		uv: info.userVerified ? 1 : 0,
		created_at: Date.now(),
		last_used_at: Date.now(),
		rp_id: rt.config.rpId
	};
	await rt.db.insertInto('passkeys').values(row).execute();
	await audit(rt, {
		action: 'factor.added',
		actor: meta.actor,
		target: { type: 'user', id: userId },
		details: { factor: 'passkey', name: row.name }
	});
	await updateEnrolmentRequirement(rt, userId);
	await notifyNewFactor(rt, userId, 'passkey', row.name);
	return row;
}

export async function authenticationOptions(
	rt: Runtime,
	opts: { userId?: string; uv?: 'required' | 'preferred' } = {}
) {
	const allow = opts.userId
		? await rt.db
				.selectFrom('passkeys')
				.select(['id', 'transports'])
				.where('user_id', '=', opts.userId)
				.execute()
		: [];
	const uv = opts.uv ?? 'preferred';
	const options = await generateAuthenticationOptions({
		rpID: rt.config.rpId,
		userVerification: uv,
		allowCredentials: allow.map((k) => ({
			id: k.id,
			transports: k.transports ? (JSON.parse(k.transports) as AuthenticatorTransport[]) : undefined
		}))
	});
	remember(rt, options.challenge, {
		purpose: 'authenticate',
		userId: opts.userId,
		expires: Date.now() + 5 * 60e3,
		uv
	});
	return options;
}

export async function finishAuthentication(
	rt: Runtime,
	response: AuthenticationResponseJSON
): Promise<{ userId: string; passkey: Passkey; uv: boolean }> {
	const pending = take(rt, response.response.clientDataJSON);
	if (!pending || pending.purpose !== 'authenticate')
		throw new PasskeyError('That took too long. Try again.');
	const key = await rt.db
		.selectFrom('passkeys')
		.selectAll()
		.where('id', '=', response.id)
		.executeTakeFirst();
	if (!key)
		throw new PasskeyError(
			'This passkey isn’t registered here any more. Try another, or use another way to sign in.'
		);
	if (pending.userId && pending.userId !== key.user_id)
		throw new PasskeyError('That passkey belongs to a different account.');
	const v = await verifyAuthenticationResponse({
		response,
		expectedChallenge: pending.challenge,
		expectedOrigin: expectedOrigins(rt),
		expectedRPID: [rt.config.rpId, key.rp_id],
		credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
		requireUserVerification: pending.uv === 'required'
	});
	if (!v.verified) throw new PasskeyError('Your device’s answer didn’t check out. Try again.');
	const uv = v.authenticationInfo.userVerified;
	await rt.db
		.updateTable('passkeys')
		.set({
			counter: v.authenticationInfo.newCounter,
			last_used_at: Date.now(),
			backed_up: v.authenticationInfo.credentialBackedUp ? 1 : 0,
			...(uv ? { uv: 1 } : {})
		})
		.where('id', '=', key.id)
		.execute();
	return { userId: key.user_id, passkey: key, uv };
}

export async function renamePasskey(rt: Runtime, userId: string, id: string, name: string) {
	await rt.db
		.updateTable('passkeys')
		.set({ name: name.slice(0, 60) })
		.where('id', '=', id)
		.where('user_id', '=', userId)
		.execute();
}

export async function removePasskey(rt: Runtime, userId: string, id: string, actor?: Actor) {
	await rt.db.deleteFrom('passkeys').where('id', '=', id).where('user_id', '=', userId).execute();
	await audit(rt, {
		action: 'factor.removed',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'passkey' }
	});
	await updateEnrolmentRequirement(rt, userId);
}

/** A portal notice and, with SMTP, an email whenever a factor is added. */
export async function notifyNewFactor(rt: Runtime, userId: string, factor: string, name?: string) {
	await rt.db
		.insertInto('notifications')
		.values({
			id: crypto.randomUUID(),
			user_id: userId,
			kind: 'factor.added',
			data: JSON.stringify({ factor, name }),
			created_at: Date.now(),
			read_at: null
		})
		.execute();
	rt.bus.publish({ type: 'security-changed', userId });
	const { sendTemplate } = await import('../services/email.ts');
	void sendTemplate(rt, userId, 'factor-added', { factor, name }).catch(() => {});
}
