// Domain migration: moving idp from one address to another.
//   1. Prepare: `server.next_url` set. The old host is still the issuer; signed-in users are
//      asked to make a passkey on the new host via a handoff.
//   2. Cutover: `url` becomes the new address, the old one moves to `previous_urls`. A checklist
//      shows which OIDC clients have logged in against the new issuer.
//   3. Grace: the old host only serves handoffs (sign in with the old passkey there, then a
//      one-time code is POSTed to the new host).
//   4. Close-out: dashboard of who has moved; removing `previous_urls` warns about passkey-only
//      people who haven't.
import type { Kysely } from 'kysely';
import type { Runtime } from '../runtime.ts';
import type { FactorUse } from '../auth/levels.ts';
import type { Config } from '../config/resolve.ts';
import type { DB } from '../db/schema.ts';
import { randomId, sha256 } from '../crypto.ts';

export type Phase = 'none' | 'prepare' | 'grace';

export const HANDOFF_TTL_MS = 60e3;
export const STATE_COOKIE = 'idp_handoff_state';

function host(u: string): string {
	try {
		return new URL(u).hostname;
	} catch {
		return '';
	}
}

export function originOf(u: string): string {
	try {
		return new URL(u).origin;
	} catch {
		return '';
	}
}

export function phase(c: Config): Phase {
	if (c.nextUrl) return 'prepare';
	if (c.previousUrls.length) return 'grace';
	return 'none';
}

/** The address people are moving to. */
export function newUrl(c: Config): string | undefined {
	const p = phase(c);
	return p === 'prepare' ? c.nextUrl : p === 'grace' ? c.url : undefined;
}

/** The address(es) people are moving away from. */
export function oldUrls(c: Config): string[] {
	const p = phase(c);
	return p === 'prepare' ? [c.url, ...c.previousUrls] : p === 'grace' ? c.previousUrls : [];
}

/** The WebAuthn RP ID passkeys made on `u` get. A configured rp_id that covers the host wins. */
export function rpIdFor(c: Config, u: string): string {
	const h = host(u);
	if (h === c.rpId || h.endsWith('.' + c.rpId)) return c.rpId;
	return h;
}

export interface MigrationInfo {
	phase: Phase;
	newUrl?: string;
	oldUrls: string[];
	newRpId?: string;
	/** RP IDs of passkeys that won't work on the new address. Empty when passkeys carry over. */
	oldRpIds: string[];
}

export function migrationInfo(c: Config): MigrationInfo {
	const p = phase(c);
	const nu = newUrl(c);
	const newRpId = nu ? rpIdFor(c, nu) : undefined;
	const oldRpIds = [...new Set(oldUrls(c).map((u) => rpIdFor(c, u)))].filter((r) => r !== newRpId);
	return { phase: p, newUrl: nu, oldUrls: oldUrls(c), newRpId, oldRpIds };
}

/** Which side of the move a request origin is on. */
export function roleOf(c: Config, origin: string): 'new' | 'old' | 'other' {
	const info = migrationInfo(c);
	if (info.newUrl && originOf(info.newUrl) === origin) return 'new';
	if (info.oldUrls.some((u) => originOf(u) === origin)) return 'old';
	return 'other';
}

/** Should the portal on this host nudge the user to set up the new address? */
export async function needsHandoff(rt: Runtime, userId: string, origin: string): Promise<boolean> {
	const info = migrationInfo(rt.config);
	if (info.phase === 'none' || !info.oldRpIds.length || roleOf(rt.config, origin) !== 'old')
		return false;
	const row = await rt.db
		.selectFrom('passkeys')
		.select('id')
		.where('user_id', '=', userId)
		.where('rp_id', '=', info.newRpId!)
		.executeTakeFirst();
	return !row;
}

// Handoff codes --------------------------------------------------------------------

export async function createHandoff(
	rt: Runtime,
	userId: string,
	state: string,
	/** The old session's factors: the new session gets the same level, no more. */
	factors: FactorUse[] = []
): Promise<string> {
	const code = randomId(24);
	const now = Date.now();
	await rt.db
		.deleteFrom('handoffs')
		.where('expires_at', '<', now - 3600e3)
		.execute();
	await rt.db
		.insertInto('handoffs')
		.values({
			code_hash: sha256(code),
			user_id: userId,
			state,
			created_at: now,
			expires_at: now + HANDOFF_TTL_MS,
			used_at: null,
			factors: JSON.stringify(factors.filter((f) => f.m !== 'link'))
		})
		.execute();
	return code;
}

/** Single use, short-lived, bound to the state the new host handed out. Returns the user. */
export async function redeemHandoff(
	rt: Runtime,
	code: string,
	state: string
): Promise<string | null> {
	return (await redeemHandoffWithFactors(rt, code, state))?.userId ?? null;
}

/** As `redeemHandoff`, plus the factors of the session that minted the code. */
export async function redeemHandoffWithFactors(
	rt: Runtime,
	code: string,
	state: string
): Promise<{ userId: string; factors: FactorUse[] } | null> {
	if (!code || !state) return null;
	const now = Date.now();
	const row = await rt.db
		.selectFrom('handoffs')
		.selectAll()
		.where('code_hash', '=', sha256(code))
		.executeTakeFirst();
	if (!row || row.used_at || row.expires_at < now || row.state !== state) return null;
	const res = await rt.db
		.updateTable('handoffs')
		.set({ used_at: now })
		.where('code_hash', '=', row.code_hash)
		.where('used_at', 'is', null)
		.executeTakeFirst();
	if (!Number(res.numUpdatedRows)) return null;
	const user = await rt.db
		.selectFrom('users')
		.select(['id', 'disabled_at'])
		.where('id', '=', row.user_id)
		.executeTakeFirst();
	if (!user || user.disabled_at) return null;
	let factors: FactorUse[];
	try {
		factors = row.factors ? (JSON.parse(row.factors) as FactorUse[]) : [];
	} catch {
		factors = [];
	}
	return { userId: user.id, factors };
}

// Close-out ------------------------------------------------------------------------

export interface MigrationUser {
	id: string;
	username: string;
	name: string;
	email: string | null;
	oldKeys: number;
	newKeys: number;
	passkeyOnly: boolean;
	migrated: boolean;
	lastSeenAt: number | null;
}

/** People with passkeys on an old RP ID, and whether they have one for the new address. */
export async function migrationUsers(
	db: Kysely<DB>,
	info: Pick<MigrationInfo, 'newRpId' | 'oldRpIds'>
): Promise<MigrationUser[]> {
	if (!info.oldRpIds.length) return [];
	const keys = await db.selectFrom('passkeys').select(['user_id', 'rp_id']).execute();
	const per = new Map<string, { old: number; new: number }>();
	for (const k of keys) {
		const e = per.get(k.user_id) ?? { old: 0, new: 0 };
		if (k.rp_id === info.newRpId) e.new++;
		else if (info.oldRpIds.includes(k.rp_id)) e.old++;
		per.set(k.user_id, e);
	}
	const ids = [...per].filter(([, e]) => e.old > 0).map(([id]) => id);
	if (!ids.length) return [];
	const users = await db
		.selectFrom('users')
		.select(['id', 'username', 'name', 'email', 'password_hash', 'last_seen_at'])
		.where('id', 'in', ids)
		.where('disabled_at', 'is', null)
		.execute();
	const linked = new Set(
		(
			await db.selectFrom('upstream_links').select('user_id').where('user_id', 'in', ids).execute()
		).map((r) => r.user_id)
	);
	return users
		.map((u) => {
			const e = per.get(u.id)!;
			return {
				id: u.id,
				username: u.username,
				name: u.name,
				email: u.email,
				oldKeys: e.old,
				newKeys: e.new,
				passkeyOnly: !u.password_hash && !linked.has(u.id),
				migrated: e.new > 0,
				lastSeenAt: u.last_seen_at
			};
		})
		.sort(
			(a, b) =>
				Number(a.migrated) - Number(b.migrated) ||
				Number(b.passkeyOnly) - Number(a.passkeyOnly) ||
				a.username.localeCompare(b.username)
		);
}

export interface ClientCheck {
	key: string;
	name: string;
	done: boolean;
	issuerSeen: string | null;
	issuerSeenAt: number | null;
}

/** OIDC clients whose issuer must change; each ticks off on its first login against the new one. */
export async function clientChecklist(rt: Runtime): Promise<ClientCheck[]> {
	const nu = newUrl(rt.config);
	if (!nu) return [];
	const states = new Map(
		(await rt.db.selectFrom('client_state').selectAll().execute()).map((s) => [s.client_key, s])
	);
	return [...rt.config.clients.values()]
		.filter((c) => c.type === 'oidc')
		.map((c) => {
			const s = states.get(c.key);
			return {
				key: c.key,
				name: c.name,
				done: phase(rt.config) === 'grace' && s?.issuer_seen === nu,
				issuerSeen: s?.issuer_seen ?? null,
				issuerSeenAt: s?.issuer_seen_at ?? null
			};
		})
		.sort((a, b) => Number(a.done) - Number(b.done) || a.key.localeCompare(b.key));
}

export interface RemovalWarning {
	removed: string[];
	passkeyOnly: number;
	unmigrated: number;
	message: string;
}

/**
 * Applying `next` over `prev` drops addresses whose passkeys then stop working. Counts the
 * people who haven't made a passkey for an address that stays, especially passkey-only ones.
 */
export async function removalWarning(
	db: Kysely<DB>,
	prev: Config | undefined,
	next: Config
): Promise<RemovalWarning | null> {
	if (!prev) return null;
	const keep = new Set(
		[next.url, next.nextUrl, ...next.previousUrls].filter(Boolean).map((u) => rpIdFor(next, u!))
	);
	keep.add(next.rpId);
	const before = new Set(
		[prev.url, prev.nextUrl, ...prev.previousUrls].filter(Boolean).map((u) => rpIdFor(prev, u!))
	);
	before.add(prev.rpId);
	const removed = [...before].filter((r) => !keep.has(r));
	if (!removed.length) return null;
	const users = await migrationUsers(db, { newRpId: '\0none', oldRpIds: removed });
	// Someone with a passkey on any RP ID that stays has moved.
	const keys = await db.selectFrom('passkeys').select(['user_id', 'rp_id']).execute();
	const moved = new Set(keys.filter((k) => keep.has(k.rp_id)).map((k) => k.user_id));
	const left = users.filter((u) => !moved.has(u.id));
	const passkeyOnly = left.filter((u) => u.passkeyOnly).length;
	if (!left.length) return null;
	return {
		removed,
		passkeyOnly,
		unmigrated: left.length,
		message:
			`Removing ${removed.join(', ')} retires passkeys of ${left.length} ${left.length === 1 ? 'person' : 'people'} who haven't made one for the new address` +
			(passkeyOnly
				? `; ${passkeyOnly} of them ${passkeyOnly === 1 ? 'has' : 'have'} only passkeys and will need a setup link`
				: '')
	};
}

/** The reminder email link: the old host's start page, which signs in and hands off. */
export function reminderLink(c: Config): string | undefined {
	const old = oldUrls(c)[0];
	return old ? `${old}/migrate/start` : undefined;
}
