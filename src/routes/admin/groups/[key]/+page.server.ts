import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { groupSummaries } from '#lib/server/services/admin-data.ts';
import { durationText } from '#lib/server/services/admin-ops.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends(
		'live:membership-changed',
		'live:requests-changed',
		'live:config-changed',
		'live:user-changed'
	);
	const { rt } = event.locals;
	const c = rt.config;
	const g = c.groups.get(event.params.key);
	if (!g) error(404, `There’s no group called ${event.params.key}. Groups are defined in config.`);
	const summary = (await groupSummaries(rt)).find((s) => s.key === g.key)!;
	const members = await rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.leftJoin('users as by', 'by.id', 'memberships.added_by')
		.select([
			'users.id',
			'users.name',
			'users.username',
			'users.avatar',
			'users.disabled_at',
			'memberships.source',
			'memberships.upstream',
			'memberships.added_at',
			'by.name as by_name'
		])
		.where('memberships.group_key', '=', g.key)
		.orderBy('users.name')
		.execute();
	const requests = await rt.db
		.selectFrom('join_requests')
		.innerJoin('users', 'users.id', 'join_requests.user_id')
		.select([
			'join_requests.id',
			'join_requests.created_at',
			'users.id as user_id',
			'users.name',
			'users.username'
		])
		.where('join_requests.group_key', '=', g.key)
		.where('join_requests.status', '=', 'pending')
		.where('join_requests.expires_at', '>', Date.now())
		.execute();
	const managerIds = new Set(summary.managers.map((m) => m.id));
	const people = await rt.db
		.selectFrom('users')
		.select(['id', 'name', 'username'])
		.where('disabled_at', 'is', null)
		.orderBy('name')
		.execute();
	const managingGroups = [...c.groups.values()]
		.filter((x) => x.manages.includes(g.key))
		.map((x) => x.key);
	const lastSync = await rt.db
		.selectFrom('upstream_links')
		.select(rt.db.fn.max('last_login_at').as('at'))
		.executeTakeFirst();
	return {
		group: {
			...summary,
			permissions: g.permissions.map((p) =>
				typeof p === 'string'
					? p
					: Object.entries(p)
							.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : JSON.stringify(v)}`)
							.join('; ')
			),
			leavable: g.leavable,
			requestExpiry: durationText(g.requestExpiryMs),
			requestExpiryMs: g.requestExpiryMs,
			managingGroups,
			renamedFrom: g.renamedFrom
		},
		members: members.map((m) => ({
			id: m.id,
			name: m.name,
			username: m.username,
			avatar: m.avatar ? `/avatar/${m.id}` : null,
			disabled: !!m.disabled_at,
			// A membership can be synced by several upstreams (stored as a comma-separated list).
			upstream: m.upstream
				? m.upstream
						.split(',')
						.map((k) => c.upstreams.get(k)?.displayName ?? k)
						.join(' and ')
				: null,
			source: m.source,
			addedAt: m.added_at,
			by: m.by_name,
			manager: managerIds.has(m.id)
		})),
		requests: requests.map((r) => ({
			id: r.id,
			at: r.created_at,
			userId: r.user_id,
			name: r.name,
			username: r.username
		})),
		people,
		groupKeys: [...c.groups.keys()],
		writable: c.writable,
		lastSyncAt: summary.synced.length ? (lastSync?.at ?? null) : null
	};
};
