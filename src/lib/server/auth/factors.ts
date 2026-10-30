// Passwords, TOTP, recovery codes, app passwords and email codes.
import crypto from 'node:crypto';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { generateSecret, generateURI, verifySync } from 'otplib';
import type { Runtime } from '../runtime.ts';
import {
	appPassword,
	decrypt,
	encrypt,
	numericCode,
	randomId,
	recoveryCode,
	sha256
} from '../crypto.ts';
import { audit, type Actor } from '../services/audit.ts';
import { updateEnrolmentRequirement } from './enrolment.ts';

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

// Passwords ----------------------------------------------------------------

export async function hashPassword(pw: string) {
	return argonHash(pw, ARGON);
}

const DUMMY =
	'$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Hj2Zq4bH0b2Xy3QvJbJmR4Wb9mJ6vMvO8gH6z5qk2xQ';

export async function verifyPassword(hash: string | null, pw: string): Promise<boolean> {
	if (!hash) {
		// Spend similar time so unknown users and users without passwords look alike.
		await argonVerify(DUMMY, pw).catch(() => false);
		return false;
	}
	try {
		return await argonVerify(hash, pw);
	} catch {
		return false;
	}
}

export interface PasswordCheck {
	long: boolean;
	short: boolean;
	breached: boolean | null; // null = not checked
}

export async function checkPassword(rt: Runtime, pw: string): Promise<PasswordCheck> {
	const p = rt.config.auth.password;
	return {
		long: pw.length >= p.minLength,
		short: pw.length <= p.maxLength,
		breached: p.checkBreached ? await isBreached(pw) : null
	};
}

/** HIBP range API with k-anonymity: only the first 5 hex chars of the SHA-1 leave. */
export async function isBreached(pw: string): Promise<boolean | null> {
	const sha1 = crypto.createHash('sha1').update(pw).digest('hex').toUpperCase();
	try {
		const res = await fetch(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, {
			headers: { 'Add-Padding': 'true' },
			signal: AbortSignal.timeout(4000)
		});
		if (!res.ok) return null;
		const text = await res.text();
		return text.split('\n').some((l) => {
			const [suffix, count] = l.trim().split(':');
			return suffix === sha1.slice(5) && Number(count) > 0;
		});
	} catch {
		return null;
	}
}

export async function setPassword(rt: Runtime, userId: string, pw: string, actor?: Actor) {
	const had = await rt.db
		.selectFrom('users')
		.select('password_hash')
		.where('id', '=', userId)
		.executeTakeFirst();
	await rt.db
		.updateTable('users')
		.set({ password_hash: await hashPassword(pw), password_set_at: Date.now() })
		.where('id', '=', userId)
		.execute();
	await audit(rt, {
		action: had?.password_hash ? 'factor.password_changed' : 'factor.added',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'password' }
	});
	await updateEnrolmentRequirement(rt, userId);
}

export async function removePassword(rt: Runtime, userId: string, actor?: Actor) {
	await rt.db
		.updateTable('users')
		.set({ password_hash: null, password_set_at: null })
		.where('id', '=', userId)
		.execute();
	await audit(rt, {
		action: 'factor.removed',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'password' }
	});
	await updateEnrolmentRequirement(rt, userId);
}

// TOTP -----------------------------------------------------------------------

export function newTotpSecret(): string {
	return generateSecret();
}

export function totpUri(rt: Runtime, secret: string, account: string): string {
	return generateURI({ issuer: rt.config.branding.name, label: account, secret });
}

function checkTotp(secret: string, code: string, lastStep: number): number | null {
	const token = code.replace(/\D/g, '');
	if (token.length !== 6) return null;
	const r = verifySync({ secret, token, epochTolerance: 30 });
	if (!r.valid) return null;
	const step = (r as { timeStep: number }).timeStep + ((r as { delta?: number }).delta ?? 0);
	if (step <= lastStep) return null; // replay
	return step;
}

export async function enableTotp(
	rt: Runtime,
	userId: string,
	secret: string,
	code: string,
	actor?: Actor
): Promise<boolean> {
	const step = checkTotp(secret, code, 0);
	if (step === null) return false;
	await rt.db
		.insertInto('totp')
		.values({
			user_id: userId,
			secret_enc: encrypt(rt.keys, secret),
			created_at: Date.now(),
			last_step: step
		})
		.onConflict((oc) =>
			oc.column('user_id').doUpdateSet({
				secret_enc: encrypt(rt.keys, secret),
				created_at: Date.now(),
				last_step: step
			})
		)
		.execute();
	await audit(rt, {
		action: 'factor.added',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'totp' }
	});
	await updateEnrolmentRequirement(rt, userId);
	return true;
}

export async function verifyUserTotp(rt: Runtime, userId: string, code: string): Promise<boolean> {
	const row = await rt.db
		.selectFrom('totp')
		.selectAll()
		.where('user_id', '=', userId)
		.executeTakeFirst();
	if (!row) return false;
	const step = checkTotp(decrypt(rt.keys, row.secret_enc), code, row.last_step);
	if (step === null) return false;
	// Conditional, so two requests racing with the same code can't both use it.
	const res = await rt.db
		.updateTable('totp')
		.set({ last_step: step })
		.where('user_id', '=', userId)
		.where('last_step', '<', step)
		.executeTakeFirst();
	return Number(res.numUpdatedRows) > 0;
}

export async function removeTotp(rt: Runtime, userId: string, actor?: Actor) {
	await rt.db.deleteFrom('totp').where('user_id', '=', userId).execute();
	await audit(rt, {
		action: 'factor.removed',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'totp' }
	});
	await updateEnrolmentRequirement(rt, userId);
}

// Recovery codes -----------------------------------------------------------

const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function newRecoveryCodes(
	rt: Runtime,
	userId: string,
	actor?: Actor
): Promise<string[]> {
	const codes = Array.from({ length: rt.config.auth.recoveryCodes }, recoveryCode);
	const now = Date.now();
	await rt.db.transaction().execute(async (tx) => {
		await tx.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
		for (const c of codes)
			await tx
				.insertInto('recovery_codes')
				.values({
					user_id: userId,
					code_hash: sha256(`recovery:${userId}:${normCode(c)}`),
					created_at: now,
					used_at: null
				})
				.execute();
	});
	await audit(rt, {
		action: 'factor.added',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'recovery_codes' }
	});
	return codes;
}

export async function useRecoveryCode(rt: Runtime, userId: string, code: string): Promise<boolean> {
	const h = sha256(`recovery:${userId}:${normCode(code)}`);
	const res = await rt.db
		.updateTable('recovery_codes')
		.set({ used_at: Date.now() })
		.where('user_id', '=', userId)
		.where('code_hash', '=', h)
		.where('used_at', 'is', null)
		.executeTakeFirst();
	return Number(res.numUpdatedRows) === 1;
}

export async function recoveryStatus(rt: Runtime, userId: string) {
	const rows = await rt.db
		.selectFrom('recovery_codes')
		.select(['used_at', 'created_at'])
		.where('user_id', '=', userId)
		.execute();
	return {
		total: rows.length,
		left: rows.filter((r) => !r.used_at).length,
		createdAt: rows[0]?.created_at ?? null
	};
}

// App passwords ------------------------------------------------------------

export async function createAppPassword(
	rt: Runtime,
	userId: string,
	clientKey: string,
	name: string,
	actor?: Actor
) {
	const pw = appPassword();
	const id = randomId(9);
	await rt.db
		.insertInto('app_passwords')
		.values({
			id,
			user_id: userId,
			client_key: clientKey,
			name: name.slice(0, 60) || 'App password',
			hash: sha256(`app:${pw}`),
			created_at: Date.now(),
			last_used_at: null
		})
		.execute();
	await audit(rt, {
		action: 'factor.added',
		actor,
		target: { type: 'user', id: userId },
		client: clientKey,
		details: { factor: 'app_password', name }
	});
	return { id, password: pw };
}

/** Checks an app password for a client; returns its id when it matches. */
export async function verifyAppPassword(
	rt: Runtime,
	userId: string,
	clientKey: string,
	pw: string
): Promise<string | null> {
	const h = sha256(`app:${pw.trim().toLowerCase()}`);
	const row = await rt.db
		.selectFrom('app_passwords')
		.select('id')
		.where('user_id', '=', userId)
		.where('client_key', '=', clientKey)
		.where('hash', '=', h)
		.executeTakeFirst();
	if (!row) return null;
	await rt.db
		.updateTable('app_passwords')
		.set({ last_used_at: Date.now() })
		.where('id', '=', row.id)
		.execute();
	return row.id;
}

export async function revokeAppPassword(rt: Runtime, userId: string, id: string, actor?: Actor) {
	await rt.db
		.deleteFrom('app_passwords')
		.where('id', '=', id)
		.where('user_id', '=', userId)
		.execute();
	await audit(rt, {
		action: 'factor.removed',
		actor,
		target: { type: 'user', id: userId },
		details: { factor: 'app_password' }
	});
}

// Email codes --------------------------------------------------------------

export const EMAIL_CODE_TTL = 10 * 60e3;
export const EMAIL_CODE_ATTEMPTS = 5;

export async function createEmailCode(
	rt: Runtime,
	userId: string,
	email: string,
	purpose: 'login' | 'verify'
): Promise<string> {
	const code = numericCode(6);
	const now = Date.now();
	await rt.db
		.updateTable('email_codes')
		.set({ used_at: now })
		.where('user_id', '=', userId)
		.where('purpose', '=', purpose)
		.where('used_at', 'is', null)
		.execute();
	await rt.db
		.insertInto('email_codes')
		.values({
			id: randomId(9),
			user_id: userId,
			purpose,
			code_hash: sha256(`email:${userId}:${code}`),
			email,
			created_at: now,
			expires_at: now + EMAIL_CODE_TTL,
			attempts: 0,
			used_at: null
		})
		.execute();
	return code;
}

export async function lastEmailCodeAt(
	rt: Runtime,
	userId: string,
	purpose: string
): Promise<number | null> {
	const r = await rt.db
		.selectFrom('email_codes')
		.select('created_at')
		.where('user_id', '=', userId)
		.where('purpose', '=', purpose)
		.orderBy('created_at', 'desc')
		.executeTakeFirst();
	return r?.created_at ?? null;
}

export async function verifyEmailCode(
	rt: Runtime,
	userId: string,
	purpose: 'login' | 'verify',
	code: string
): Promise<{ ok: boolean; email?: string; left?: number }> {
	const row = await rt.db
		.selectFrom('email_codes')
		.selectAll()
		.where('user_id', '=', userId)
		.where('purpose', '=', purpose)
		.where('used_at', 'is', null)
		.where('expires_at', '>', Date.now())
		.orderBy('created_at', 'desc')
		.executeTakeFirst();
	if (!row || row.attempts >= EMAIL_CODE_ATTEMPTS) return { ok: false, left: 0 };
	const ok = row.code_hash === sha256(`email:${userId}:${code.replace(/\D/g, '')}`);
	if (ok) {
		// Single use even when two requests race with the same code.
		const res = await rt.db
			.updateTable('email_codes')
			.set({ used_at: Date.now() })
			.where('id', '=', row.id)
			.where('used_at', 'is', null)
			.executeTakeFirst();
		if (!Number(res.numUpdatedRows)) return { ok: false, left: 0 };
		return { ok, email: row.email, left: EMAIL_CODE_ATTEMPTS - row.attempts - 1 };
	}
	await rt.db
		.updateTable('email_codes')
		.set((eb) => ({ attempts: eb('attempts', '+', 1) }))
		.where('id', '=', row.id)
		.execute();
	return { ok, email: row.email, left: EMAIL_CODE_ATTEMPTS - row.attempts - 1 };
}

export function maskEmail(email: string): string {
	const [local, domain] = email.split('@');
	return `${local[0]}•••@${domain}`;
}
