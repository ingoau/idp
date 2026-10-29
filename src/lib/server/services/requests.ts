// Self-join requests: who can ask, who approves, and the notices that go with them.
import type { Runtime } from '../runtime.ts';
import { randomId } from '../crypto.ts';
import { audit, type Actor } from './audit.ts';
import {
	addMember,
	adminUsers,
	getUser,
	managersOf,
	userGroups,
	DirectoryError
} from './directory.ts';
import { sendMail } from './email.ts';

/** Groups a user may ask to join (and can therefore see). */
export function requestableFor(rt: Runtime, groups: string[]): string[] {
	return [...rt.config.groups.values()]
		.filter((g) => !g.hidden && !groups.includes(g.key) && g.requestableBy.length)
		.filter((g) => g.requestableBy.includes('*') || g.requestableBy.some((x) => groups.includes(x)))
		.map((g) => g.key);
}

export async function requestToJoin(rt: Runtime, userId: string, group: string, actor: Actor) {
	const groups = await userGroups(rt, userId);
	if (!requestableFor(rt, groups).includes(group))
		throw new DirectoryError('You can’t ask to join that group');
	const pending = await rt.db
		.selectFrom('join_requests')
		.select('id')
		.where('user_id', '=', userId)
		.where('group_key', '=', group)
		.where('status', '=', 'pending')
		.executeTakeFirst();
	if (pending) return pending.id;
	const g = rt.config.groups.get(group)!;
	const id = randomId(9);
	const now = Date.now();
	await rt.db
		.insertInto('join_requests')
		.values({
			id,
			user_id: userId,
			group_key: group,
			created_at: now,
			expires_at: now + g.requestExpiryMs,
			status: 'pending',
			decided_by: null,
			decided_at: null
		})
		.execute();
	const user = await getUser(rt, userId);
	await audit(rt, {
		action: 'group.join_requested',
		actor,
		target: { type: 'user', id: userId, name: user?.name },
		details: { group }
	});
	rt.bus.publish({ type: 'requests-changed', groups: [group] });
	// Email and push go to the group's managers, or admins when it has none.
	const managers = await managersOf(rt, group);
	const notify = managers.length ? managers : await adminUsers(rt);
	for (const m of notify)
		if (m.email)
			void sendMail(rt, m.email, 'join-request', {
				user: m.name.split(' ')[0],
				requester: user?.name,
				group,
				link: `${rt.config.url}/groups`
			}).catch((e) => rt.log.warn({ err: e }, 'join request email failed'));
	return id;
}

export async function decideRequest(rt: Runtime, id: string, approve: boolean, actor: Actor) {
	const r = await rt.db
		.selectFrom('join_requests')
		.selectAll()
		.where('id', '=', id)
		.executeTakeFirst();
	if (!r || r.status !== 'pending') throw new DirectoryError('That request was already handled');
	if (approve) await addMember(rt, r.user_id, r.group_key, { source: 'request', actor });
	await rt.db
		.updateTable('join_requests')
		.set({ status: approve ? 'approved' : 'denied', decided_by: actor.id, decided_at: Date.now() })
		.where('id', '=', id)
		.execute();
	if (!approve)
		await audit(rt, {
			action: 'group.join_denied',
			actor,
			target: { type: 'user', id: r.user_id },
			details: { group: r.group_key }
		});
	rt.bus.publish({ type: 'requests-changed', groups: [r.group_key] });
	rt.bus.publish({ type: 'membership-changed', userIds: [r.user_id], groups: [r.group_key] });
	return r;
}

export async function withdrawRequest(rt: Runtime, userId: string, id: string) {
	await rt.db
		.updateTable('join_requests')
		.set({ status: 'withdrawn', decided_at: Date.now() })
		.where('id', '=', id)
		.where('user_id', '=', userId)
		.where('status', '=', 'pending')
		.execute();
}

export async function expireJoinRequests(rt: Runtime) {
	const now = Date.now();
	const due = await rt.db
		.selectFrom('join_requests')
		.select('group_key')
		.distinct()
		.where('status', '=', 'pending')
		.where('expires_at', '<', now)
		.execute();
	if (!due.length) return;
	await rt.db
		.updateTable('join_requests')
		.set({ status: 'expired' })
		.where('status', '=', 'pending')
		.where('expires_at', '<', now)
		.execute();
	rt.bus.publish({ type: 'requests-changed', groups: due.map((d) => d.group_key) });
}

/** Pending requests the given person can approve. */
export async function requestsToReview(rt: Runtime, groups: string[], admin: boolean) {
	const managed = admin
		? [...rt.config.groups.keys()]
		: [...rt.config.groups.values()]
				.filter((g) => g.manages.length && groups.includes(g.key))
				.flatMap((g) => g.manages);
	if (!managed.length) return [];
	return rt.db
		.selectFrom('join_requests')
		.innerJoin('users', 'users.id', 'join_requests.user_id')
		.select([
			'join_requests.id',
			'join_requests.group_key',
			'join_requests.created_at',
			'join_requests.expires_at',
			'users.id as user_id',
			'users.name',
			'users.username'
		])
		.where('join_requests.status', '=', 'pending')
		.where('join_requests.group_key', 'in', [...new Set(managed)])
		.where('join_requests.expires_at', '>', Date.now())
		.orderBy('join_requests.created_at', 'desc')
		.execute();
}
