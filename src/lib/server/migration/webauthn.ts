// Passkey ceremonies bound to a specific RP ID, for the move between addresses:
//  - registering a passkey for the NEW address while the old one is still the issuer, and
//  - signing in with an OLD-address passkey on the old host during the grace phase.
// The regular ceremonies always use the configured RP ID, which is right for neither.
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type RegistrationResponseJSON
} from '@simplewebauthn/server';
import type { Runtime } from '../runtime.ts';
import type { Passkey } from '../db/schema.ts';
import { audit, type Actor } from '../services/audit.ts';
import { defaultPasskeyName, notifyNewFactor, PasskeyError } from '../auth/passkeys.ts';
import { updateEnrolmentRequirement } from '../auth/enrolment.ts';
import { migrationInfo, originOf, rpIdFor } from './index.ts';

interface Pending {
	purpose: 'register' | 'authenticate';
	userId?: string;
	rpId: string;
	origin: string;
	expires: number;
}

function store(rt: Runtime) {
	return rt.feature('migration.webauthn', () => new Map<string, Pending>());
}

function remember(rt: Runtime, challenge: string, p: Pending) {
	const m = store(rt);
	const now = Date.now();
	for (const [k, v] of m) if (v.expires < now) m.delete(k);
	m.set(challenge, p);
}

function take(rt: Runtime, clientDataJSON: string): (Pending & { challenge: string }) | null {
	try {
		const data = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
		const p = store(rt).get(data.challenge);
		store(rt).delete(data.challenge);
		if (!p || p.expires < Date.now()) return null;
		return { ...p, challenge: data.challenge };
	} catch {
		return null;
	}
}

/** Registration for the new address. Only valid when called on the new host. */
export async function newHostRegistrationOptions(
	rt: Runtime,
	user: { id: string; username: string; name: string }
) {
	const info = migrationInfo(rt.config);
	if (!info.newUrl || !info.newRpId) throw new PasskeyError('No move is in progress.');
	const existing = await rt.db
		.selectFrom('passkeys')
		.select(['id', 'transports'])
		.where('user_id', '=', user.id)
		.where('rp_id', '=', info.newRpId)
		.execute();
	const options = await generateRegistrationOptions({
		rpName: rt.config.branding.name,
		rpID: info.newRpId,
		userName: user.username,
		userDisplayName: user.name,
		userID: new TextEncoder().encode(user.id),
		attestationType: 'none',
		excludeCredentials: existing.map((k) => ({
			id: k.id,
			transports: k.transports ? JSON.parse(k.transports) : undefined
		})),
		authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }
	});
	remember(rt, options.challenge, {
		purpose: 'register',
		userId: user.id,
		rpId: info.newRpId,
		origin: originOf(info.newUrl),
		expires: Date.now() + 5 * 60e3
	});
	return options;
}

export async function finishNewHostRegistration(
	rt: Runtime,
	userId: string,
	response: RegistrationResponseJSON,
	meta: { userAgent?: string | null; actor?: Actor }
): Promise<Passkey> {
	const pending = take(rt, response.response.clientDataJSON);
	if (!pending || pending.purpose !== 'register' || pending.userId !== userId)
		throw new PasskeyError('That took too long. Try again.');
	const v = await verifyRegistrationResponse({
		response,
		expectedChallenge: pending.challenge,
		expectedOrigin: pending.origin,
		expectedRPID: pending.rpId,
		requireUserVerification: false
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
		name: defaultPasskeyName(info.aaguid, meta.userAgent),
		aaguid: info.aaguid,
		device_type: info.credentialDeviceType,
		backed_up: info.credentialBackedUp ? 1 : 0,
		uv: info.userVerified ? 1 : 0,
		created_at: Date.now(),
		last_used_at: Date.now(),
		rp_id: pending.rpId
	};
	await rt.db.insertInto('passkeys').values(row).execute();
	await audit(rt, {
		action: 'factor.added',
		actor: meta.actor,
		target: { type: 'user', id: userId },
		details: { factor: 'passkey', name: row.name, rp_id: row.rp_id, migration: true }
	});
	await updateEnrolmentRequirement(rt, userId);
	await notifyNewFactor(rt, userId, 'passkey', row.name);
	return row;
}

/** Sign-in with an old-address passkey on the old host (grace phase). */
export async function oldHostAuthenticationOptions(rt: Runtime, origin: string) {
	const c = rt.config;
	const info = migrationInfo(c);
	const old = info.oldUrls.find((u) => originOf(u) === origin);
	if (!old) throw new PasskeyError('This address isn’t one idp is moving from.');
	const rpId = rpIdFor(c, old);
	const options = await generateAuthenticationOptions({
		rpID: rpId,
		userVerification: 'preferred',
		allowCredentials: []
	});
	remember(rt, options.challenge, {
		purpose: 'authenticate',
		rpId,
		origin,
		expires: Date.now() + 5 * 60e3
	});
	return options;
}

export async function finishOldHostAuthentication(
	rt: Runtime,
	response: AuthenticationResponseJSON
): Promise<{ userId: string; uv: boolean; synced: boolean }> {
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
			'This passkey isn’t registered here any more. Ask your admin for a setup link.'
		);
	const v = await verifyAuthenticationResponse({
		response,
		expectedChallenge: pending.challenge,
		expectedOrigin: pending.origin,
		expectedRPID: [pending.rpId, key.rp_id],
		credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
		requireUserVerification: false
	});
	if (!v.verified) throw new PasskeyError('Your device’s answer didn’t check out. Try again.');
	await rt.db
		.updateTable('passkeys')
		.set({ counter: v.authenticationInfo.newCounter, last_used_at: Date.now() })
		.where('id', '=', key.id)
		.execute();
	return {
		userId: key.user_id,
		uv: v.authenticationInfo.userVerified,
		synced: key.device_type === 'multiDevice'
	};
}
