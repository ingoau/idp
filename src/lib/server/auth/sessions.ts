// Portal sessions: a random token in a host-only cookie, stored hashed, with the log of
// factors used. Idle and absolute lifetimes come from config.
import type { Runtime } from '../runtime.ts';
import type { Session, User } from '../db/schema.ts';
import { randomId, sha256 } from '../crypto.ts';
import type { FactorUse } from './levels.ts';

export const SESSION_COOKIE_SECURE = '__Host-idp_session';
export const SESSION_COOKIE_DEV = 'idp_session';

export function sessionCookieName(rt: Runtime): string {
	return rt.config.url.startsWith('https://') ? SESSION_COOKIE_SECURE : SESSION_COOKIE_DEV;
}

export interface SessionWithUser {
	session: Session;
	user: User;
	factors: FactorUse[];
}

export async function createSession(
	rt: Runtime,
	userId: string,
	factors: FactorUse[],
	meta: {
		ip?: string | null;
		userAgent?: string | null;
		remember?: boolean;
		upstream?: string | null;
	}
): Promise<{ token: string; session: Session }> {
	const token = randomId(32);
	const now = Date.now();
	const session = {
		id: sha256(token),
		user_id: userId,
		created_at: now,
		last_seen_at: now,
		expires_at: now + rt.config.sessions.absoluteMs,
		remember: meta.remember === false ? 0 : 1,
		user_agent: meta.userAgent?.slice(0, 300) ?? null,
		ip: meta.ip ?? null,
		factors: JSON.stringify(factors),
		sudo_until: null,
		revoked_at: null,
		revoked_reason: null,
		upstream: meta.upstream ?? null,
		upstream_synced_at: meta.upstream ? now : null,
		enrol_skipped_at: null
	};
	await rt.db.insertInto('sessions').values(session).execute();
	await rt.db
		.updateTable('users')
		.set({ last_seen_at: now, invited: 0 })
		.where('id', '=', userId)
		.execute();
	return { token, session };
}

export async function loadSession(
	rt: Runtime,
	token: string | undefined | null
): Promise<SessionWithUser | null> {
	if (!token) return null;
	const id = sha256(token);
	const row = await rt.db
		.selectFrom('sessions')
		.innerJoin('users', 'users.id', 'sessions.user_id')
		.selectAll('sessions')
		.select([
			'users.username',
			'users.email',
			'users.email_verified',
			'users.name',
			'users.avatar',
			'users.password_hash',
			'users.password_set_at',
			'users.created_by',
			'users.disabled_at',
			'users.disabled_by',
			'users.last_seen_at',
			'users.enrol_required_since',
			'users.grace_until',
			'users.backup_prompt_dismissed',
			'users.signed_out_all_at',
			'users.signed_out_all_by',
			'users.invited',
			'users.created_at as user_created_at'
		])
		.where('sessions.id', '=', id)
		.executeTakeFirst();
	if (!row || row.revoked_at || row.disabled_at) return null;
	const now = Date.now();
	if (row.expires_at < now || row.last_seen_at + rt.config.sessions.idleMs < now) return null;
	const session: Session = {
		id: row.id,
		user_id: row.user_id,
		created_at: row.created_at,
		last_seen_at: row.last_seen_at,
		expires_at: row.expires_at,
		remember: row.remember,
		user_agent: row.user_agent,
		ip: row.ip,
		factors: row.factors,
		sudo_until: row.sudo_until,
		revoked_at: row.revoked_at,
		revoked_reason: row.revoked_reason,
		upstream: row.upstream,
		upstream_synced_at: row.upstream_synced_at,
		enrol_skipped_at: row.enrol_skipped_at
	};
	const user: User = {
		id: row.user_id,
		username: row.username,
		email: row.email,
		email_verified: row.email_verified,
		name: row.name,
		avatar: row.avatar,
		password_hash: row.password_hash,
		password_set_at: row.password_set_at,
		created_at: row.user_created_at,
		created_by: row.created_by,
		disabled_at: row.disabled_at,
		disabled_by: row.disabled_by,
		last_seen_at: row.last_seen_at,
		enrol_required_since: row.enrol_required_since,
		grace_until: row.grace_until,
		backup_prompt_dismissed: row.backup_prompt_dismissed,
		signed_out_all_at: row.signed_out_all_at,
		signed_out_all_by: row.signed_out_all_by,
		invited: row.invited
	};
	// Touch at most once a minute.
	if (now - row.last_seen_at > 60_000) {
		await rt.db.updateTable('sessions').set({ last_seen_at: now }).where('id', '=', id).execute();
		await rt.db
			.updateTable('users')
			.set({ last_seen_at: now })
			.where('id', '=', row.user_id)
			.execute();
	}
	return { session, user, factors: JSON.parse(row.factors) };
}

export async function addFactors(
	rt: Runtime,
	sessionId: string,
	add: FactorUse[]
): Promise<FactorUse[]> {
	const row = await rt.db
		.selectFrom('sessions')
		.select(['factors', 'user_id'])
		.where('id', '=', sessionId)
		.executeTakeFirstOrThrow();
	const factors: FactorUse[] = JSON.parse(row.factors);
	for (const f of add) {
		// Keep the latest use of each method (and each upstream).
		const i = factors.findIndex((x) => x.m === f.m && x.upstream === f.upstream);
		if (i >= 0) factors[i] = { ...factors[i], ...f };
		else factors.push(f);
	}
	await rt.db
		.updateTable('sessions')
		.set({ factors: JSON.stringify(factors) })
		.where('id', '=', sessionId)
		.execute();
	// Forward auth answers from a cache: drop this session's entry, or a step-up would keep
	// being refused until it expired.
	rt.bus.publish({ type: 'session-changed', userId: row.user_id, sessionId });
	return factors;
}

export async function revokeSession(rt: Runtime, sessionId: string, reason: string) {
	const s = await rt.db
		.selectFrom('sessions')
		.select(['user_id', 'revoked_at'])
		.where('id', '=', sessionId)
		.executeTakeFirst();
	if (!s || s.revoked_at) return;
	await rt.db
		.updateTable('sessions')
		.set({ revoked_at: Date.now(), revoked_reason: reason })
		.where('id', '=', sessionId)
		.execute();
	rt.bus.publish({ type: 'signed-out', userId: s.user_id, sessionIds: [sessionId] });
	const { backchannelForSessions } = await import('../oidc/backchannel.ts');
	await backchannelForSessions(rt, s.user_id, [sessionId]);
}

export async function revokeAllSessions(
	rt: Runtime,
	userId: string,
	reason: string,
	opts: { except?: string; by?: string | null } = {}
) {
	let q = rt.db
		.selectFrom('sessions')
		.select('id')
		.where('user_id', '=', userId)
		.where('revoked_at', 'is', null);
	if (opts.except) q = q.where('id', '!=', opts.except);
	const ids = (await q.execute()).map((r) => r.id);
	if (!ids.length) return 0;
	await rt.db
		.updateTable('sessions')
		.set({ revoked_at: Date.now(), revoked_reason: reason })
		.where('id', 'in', ids)
		.execute();
	if (opts.by !== undefined && !opts.except)
		await rt.db
			.updateTable('users')
			.set({ signed_out_all_at: Date.now(), signed_out_all_by: opts.by })
			.where('id', '=', userId)
			.execute();
	rt.bus.publish({ type: 'signed-out', userId, sessionIds: ids });
	const { backchannelForSessions } = await import('../oidc/backchannel.ts');
	await backchannelForSessions(rt, userId, ids);
	return ids.length;
}

export async function listSessions(rt: Runtime, userId: string) {
	return rt.db
		.selectFrom('sessions')
		.selectAll()
		.where('user_id', '=', userId)
		.where((eb) =>
			eb.or([eb('revoked_at', 'is', null), eb('revoked_at', '>', Date.now() - 86400e3)])
		)
		.where('expires_at', '>', Date.now())
		.orderBy('last_seen_at', 'desc')
		.limit(30)
		.execute();
}

/** "Firefox on macOS" from a user agent string. */
export function describeDevice(ua: string | null | undefined): string {
	if (!ua) return 'Unknown device';
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /Firefox\//.test(ua)
			? 'Firefox'
			: /Chrome\//.test(ua)
				? 'Chrome'
				: /Safari\//.test(ua)
					? 'Safari'
					: /curl/i.test(ua)
						? 'curl'
						: 'Browser';
	const os = /iPhone/.test(ua)
		? 'iPhone'
		: /iPad/.test(ua)
			? 'iPad'
			: /Android/.test(ua)
				? 'Android'
				: /Mac OS X|Macintosh/.test(ua)
					? 'macOS'
					: /Windows/.test(ua)
						? 'Windows'
						: /Linux/.test(ua)
							? 'Linux'
							: 'a device';
	return `${browser} on ${os}`;
}
