// What happens after an upstream provider says who someone is: allow rules, finding or
// creating the account, linking, group sync and resync bookkeeping. Cookie and redirect
// handling lives in the routes (src/routes/upstream/[key]/*).
import type { Runtime } from '../runtime.ts';
import type { ResolvedUpstream } from '../config/resolve.ts';
import type { Session, User } from '../db/schema.ts';
import {
	addMember,
	getUser,
	removeMember,
	DirectoryError,
	validateUsername
} from '../services/directory.ts';
import { createUser } from '../services/accounts.ts';
import { audit, type Actor } from '../services/audit.ts';
import {
	isAllowed,
	mappedGroups,
	mayCreate,
	baseUsername,
	usernameCandidates,
	type Identity
} from './rules.ts';

/** Background requests keep working this long past resync_after before they get 401. */
export const RESYNC_GRACE_MS = 3600e3;

export function upstreamFor(rt: Runtime, key: string): ResolvedUpstream | null {
	const up = rt.config.upstreams.get(key);
	return up && up.client_id ? up : null;
}

/**
 * True when a session came from an upstream whose resync is overdue by more than the grace
 * hour. Top-level navigations get bounced through the provider by the flow engine before
 * that; non-navigation requests (fetch, SSE, forward-auth subrequests) should answer 401
 * once this is true.
 */
export function upstreamStale(
	rt: Runtime,
	session: Pick<Session, 'upstream' | 'upstream_synced_at'>,
	now = Date.now()
): boolean {
	if (!session.upstream) return false;
	const up = rt.config.upstreams.get(session.upstream);
	if (!up?.resyncAfterMs) return false;
	return now - (session.upstream_synced_at ?? 0) > up.resyncAfterMs + RESYNC_GRACE_MS;
}

export type Resolution =
	| { kind: 'user'; user: User; created: boolean; linked: boolean }
	| { kind: 'denied' }
	| { kind: 'noaccount' }
	| { kind: 'conflict' }
	| { kind: 'disabled' };

async function linkedUser(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity
): Promise<User | undefined> {
	const link = await rt.db
		.selectFrom('upstream_links')
		.select('user_id')
		.where('upstream', '=', up.key)
		.where('subject', '=', id.subject)
		.executeTakeFirst();
	return link ? getUser(rt, link.user_id) : undefined;
}

/**
 * Which local account an upstream identity signs in to.
 * `currentUserId` is whoever is signed in right now (an email match never links to
 * someone else while a different account is signed in).
 */
export async function resolveAccount(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity,
	currentUserId: string | null,
	actor: Actor
): Promise<Resolution> {
	if (!isAllowed(up, id)) return { kind: 'denied' };
	const linked = await linkedUser(rt, up, id);
	if (linked)
		return linked.disabled_at
			? { kind: 'disabled' }
			: { kind: 'user', user: linked, created: false, linked: false };

	if (id.email && id.emailVerified) {
		const byEmail = await rt.db
			.selectFrom('users')
			.selectAll()
			.where('email', '=', id.email.toLowerCase())
			.executeTakeFirst();
		if (byEmail) {
			if (currentUserId && currentUserId !== byEmail.id) return { kind: 'conflict' };
			if (byEmail.disabled_at) return { kind: 'disabled' };
			await createLink(rt, up, id, byEmail.id, actor);
			return { kind: 'user', user: byEmail, created: false, linked: true };
		}
	}

	if (!mayCreate(up, id)) return { kind: 'noaccount' };
	const user = await createFromUpstream(rt, up, id, actor);
	return { kind: 'user', user, created: true, linked: true };
}

export async function freeUsername(rt: Runtime, id: Identity): Promise<string> {
	for (const u of usernameCandidates(baseUsername(id.login, id.email))) {
		if (validateUsername(u)) continue;
		const taken = await rt.db
			.selectFrom('users')
			.select('id')
			.where('username', '=', u)
			.executeTakeFirst();
		if (!taken) return u;
	}
	throw new DirectoryError('No free username');
}

async function createFromUpstream(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity,
	actor: Actor
): Promise<User> {
	const username = await freeUsername(rt, id);
	let email = id.email && id.emailVerified ? id.email.toLowerCase() : null;
	if (
		email &&
		(await rt.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst())
	)
		email = null;
	const userId = await createUser(
		rt,
		{ username, name: id.name ?? id.login ?? username, email },
		{ actor, source: 'upstream' }
	);
	if (email)
		await rt.db.updateTable('users').set({ email_verified: 1 }).where('id', '=', userId).execute();
	await createLink(rt, up, id, userId, actor);
	// Default groups are ordinary memberships: they stay when the upstream mapping changes.
	for (const g of up.default_groups ?? []) {
		if (!rt.config.groups.has(g)) continue;
		await addMember(rt, userId, g, {
			source: 'manual',
			actor: { id: null, name: `${up.displayName} sign-in`, via: 'sign-in' }
		});
	}
	return (await getUser(rt, userId))!;
}

export async function createLink(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity,
	userId: string,
	actor: Actor
) {
	const now = Date.now();
	await rt.db
		.insertInto('upstream_links')
		.values({
			upstream: up.key,
			subject: id.subject,
			user_id: userId,
			login: id.login,
			email: id.email,
			linked_at: now,
			last_login_at: null
		})
		.onConflict((oc) => oc.columns(['upstream', 'subject']).doNothing())
		.execute();
	const user = await getUser(rt, userId);
	await audit(rt, {
		action: 'upstream.linked',
		actor,
		target: { type: 'user', id: userId, name: user?.name },
		details: { upstream: up.key, login: id.login }
	});
	rt.bus.publish({ type: 'security-changed', userId });
}

/** Whether this identity is linked to someone other than `userId`. */
export async function linkedElsewhere(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity,
	userId: string
): Promise<boolean> {
	const l = await rt.db
		.selectFrom('upstream_links')
		.select('user_id')
		.where('upstream', '=', up.key)
		.where('subject', '=', id.subject)
		.executeTakeFirst();
	if (l && l.user_id !== userId) return true;
	// One link per upstream per user.
	const mine = await rt.db
		.selectFrom('upstream_links')
		.select('subject')
		.where('upstream', '=', up.key)
		.where('user_id', '=', userId)
		.executeTakeFirst();
	return !!mine && mine.subject !== id.subject;
}

export async function isLinked(
	rt: Runtime,
	up: ResolvedUpstream,
	id: Identity,
	userId: string
): Promise<boolean> {
	const l = await rt.db
		.selectFrom('upstream_links')
		.select('user_id')
		.where('upstream', '=', up.key)
		.where('subject', '=', id.subject)
		.executeTakeFirst();
	return l?.user_id === userId;
}

/** Record a login and refresh the stored login/email shown on the profile page. */
export async function touchLink(rt: Runtime, up: ResolvedUpstream, id: Identity) {
	await rt.db
		.updateTable('upstream_links')
		.set({ last_login_at: Date.now(), login: id.login, email: id.email })
		.where('upstream', '=', up.key)
		.where('subject', '=', id.subject)
		.execute();
}

/**
 * Recompute upstream-sourced memberships: add what the mappings give, remove memberships
 * this upstream added that no longer map. Manual memberships are never touched.
 */
export async function syncGroups(
	rt: Runtime,
	up: ResolvedUpstream,
	userId: string,
	groups: string[]
): Promise<{ added: string[]; removed: string[] }> {
	const actor: Actor = { id: null, name: `${up.displayName} sync`, via: 'sign-in' };
	const want = new Set(groups.filter((g) => rt.config.groups.has(g)));
	const current = await rt.db
		.selectFrom('memberships')
		.select(['group_key', 'source', 'upstream'])
		.where('user_id', '=', userId)
		.execute();
	const added: string[] = [];
	const removed: string[] = [];
	for (const g of want) {
		if (current.some((m) => m.group_key === g)) continue;
		if (await addMember(rt, userId, g, { source: 'upstream', upstream: up.key, actor }))
			added.push(g);
	}
	for (const m of current) {
		if (m.source !== 'upstream' || m.upstream !== up.key || want.has(m.group_key)) continue;
		if (await removeMember(rt, userId, m.group_key, { actor, force: true }))
			removed.push(m.group_key);
	}
	return { added, removed };
}

export function groupsFor(rt: Runtime, up: ResolvedUpstream, id: Identity): string[] {
	return mappedGroups(up, id, (g) => rt.config.groups.has(g));
}

/** After a successful upstream login or resync for an existing session. */
export async function markSynced(rt: Runtime, sessionId: string, upstream: string) {
	await rt.db
		.updateTable('sessions')
		.set({ upstream, upstream_synced_at: Date.now() })
		.where('id', '=', sessionId)
		.execute();
}
