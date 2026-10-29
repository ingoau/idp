import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	allApps,
	appAllowed,
	canManage,
	DirectoryError,
	removeMember
} from '#lib/server/services/directory.ts';
import {
	decideRequest,
	requestableFor,
	requestToJoin,
	requestsToReview,
	withdrawRequest
} from '#lib/server/services/requests.ts';
import { requirementMet } from '#lib/server/auth/levels.ts';
import { audit } from '#lib/server/services/audit.ts';
import { actorOf, needsSudo, requireUser } from '#lib/server/web/guard.ts';
import { openRequest } from '#lib/server/services/admin-data.ts';
import type { Config } from '#lib/server/config/resolve.ts';

function appsOpenedBy(c: Config, group: string): string[] {
	return allApps(c)
		.filter((a) => !a.hidden && appAllowed(a).includes(group))
		.map((a) => a.name)
		.sort();
}

/** Groups this person manages because one of their groups says so (not via admin). */
function directlyManaged(c: Config, groups: string[]): Set<string> {
	return new Set(groups.flatMap((g) => c.groups.get(g)?.manages ?? []));
}

export const load: PageServerLoad = async (event) => {
	const s = requireUser(event);
	const { rt, groups, perms } = event.locals;
	event.depends('live:membership-changed', 'live:requests-changed', 'live:config-changed');
	const c = rt.config;
	const managed = directlyManaged(c, groups);

	const [reviews, rows, pending, counts] = await Promise.all([
		requestsToReview(rt, groups, perms.admin),
		rt.db
			.selectFrom('memberships')
			.select(['group_key', 'source', 'upstream', 'added_at'])
			.where('user_id', '=', s.user.id)
			.execute(),
		rt.db
			.selectFrom('join_requests')
			.select(['id', 'group_key', 'created_at'])
			.where('user_id', '=', s.user.id)
			.where('status', '=', 'pending')
			.where('expires_at', '>', Date.now())
			.execute(),
		rt.db
			.selectFrom('memberships')
			.select(['group_key'])
			.select((eb) => eb.fn.countAll<number>().as('n'))
			.groupBy('group_key')
			.execute()
	]);
	const countOf = new Map(counts.map((r) => [r.group_key, Number(r.n)]));

	const mine = rows
		.filter((r) => c.groups.has(r.group_key) && !c.groups.get(r.group_key)!.hidden)
		.map((r) => {
			const g = c.groups.get(r.group_key)!;
			const synced = r.source === 'upstream';
			return {
				key: g.key,
				description: g.description ?? null,
				manager: managed.has(g.key),
				members: managed.has(g.key) ? (countOf.get(g.key) ?? 0) : null,
				apps: appsOpenedBy(c, g.key),
				how:
					r.source === 'request'
						? 'joined by request'
						: synced
							? `synced from ${c.upstreams.get(r.upstream ?? '')?.displayName ?? 'another sign-in'}`
							: r.source === 'invite'
								? 'joined by invite'
								: null,
				leavable: g.leavable && !synced
			};
		})
		.sort((a, b) => Number(b.manager) - Number(a.manager) || a.key.localeCompare(b.key));

	// Groups they look after without being in them.
	const lookAfter = [...managed]
		.filter((k) => !groups.includes(k) && c.groups.has(k))
		.sort()
		.map((k) => ({ key: k, members: countOf.get(k) ?? 0, apps: appsOpenedBy(c, k) }));

	// Groups you look after aren't something to ask for (they're listed above).
	const requestable = requestableFor(rt, groups)
		.filter((k) => !managed.has(k) && !event.locals.perms.manages.has(k))
		.map((k) => c.groups.get(k)!)
		.map((g) => {
			const p = pending.find((r) => r.group_key === g.key);
			const apps = appsOpenedBy(c, g.key);
			return {
				key: g.key,
				about: g.description ?? (apps.length ? `Gives access to ${apps.join(', ')}` : null),
				requestId: p?.id ?? null
			};
		})
		.sort((a, b) => a.key.localeCompare(b.key));

	return {
		reviews: reviews.map((r) => ({
			id: r.id,
			group: r.group_key,
			name: r.name,
			username: r.username,
			userId: r.user_id,
			at: r.created_at,
			expiresAt: r.expires_at
		})),
		mine,
		lookAfter,
		requestable
	};
};

function stepUpNeeded(event: Parameters<Actions[string]>[0]) {
	const c = event.locals.rt.config;
	return !requirementMet(c, event.locals.session!.factors, { level: c.admin.level });
}

async function decide(event: Parameters<Actions[string]>[0], approve: boolean) {
	requireUser(event);
	const { rt, perms } = event.locals;
	const id = String((await event.request.formData()).get('id') ?? '');
	let r;
	try {
		r = await openRequest(rt, id);
	} catch (e) {
		if (e instanceof DirectoryError) return fail(409, { error: e.message });
		throw e;
	}
	if (!canManage(perms, r.group_key))
		return fail(403, { error: 'You can’t decide requests for that group' });
	if (stepUpNeeded(event))
		return fail(403, {
			stepup: true,
			level: rt.config.admin.level,
			error: 'Confirm it’s you first'
		});
	if (approve && rt.config.groups.get(r.group_key)?.isAdmin && needsSudo(event))
		return fail(403, {
			sudo: true,
			minutes: Math.round(rt.config.admin.sudoWindowMs / 60e3),
			error: `Adding someone to ${r.group_key} is a sensitive action.`
		});
	try {
		await decideRequest(rt, id, approve, actorOf(event));
	} catch (e) {
		if (e instanceof DirectoryError) return fail(409, { error: e.message });
		throw e;
	}
	return { ok: true };
}

export const actions: Actions = {
	approve: (event) => decide(event, true),
	deny: (event) => decide(event, false),
	leave: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const group = String((await event.request.formData()).get('group') ?? '');
		const def = rt.config.groups.get(group);
		const row = await rt.db
			.selectFrom('memberships')
			.select('source')
			.where('user_id', '=', s.user.id)
			.where('group_key', '=', group)
			.executeTakeFirst();
		if (!def || !row) return fail(404, { error: 'You’re not in that group' });
		if (!def.leavable || row.source === 'upstream')
			return fail(403, { error: 'You can’t leave this group yourself' });
		try {
			await removeMember(rt, s.user.id, group, { actor: actorOf(event) });
		} catch (e) {
			if (e instanceof DirectoryError) return fail(409, { error: e.message });
			throw e;
		}
		return { ok: true, left: group };
	},
	ask: async (event) => {
		const s = requireUser(event);
		const group = String((await event.request.formData()).get('group') ?? '');
		try {
			await requestToJoin(event.locals.rt, s.user.id, group, actorOf(event));
		} catch (e) {
			if (e instanceof DirectoryError) return fail(400, { error: e.message });
			throw e;
		}
		return { ok: true };
	},
	withdraw: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const id = String((await event.request.formData()).get('id') ?? '');
		const r = await rt.db
			.selectFrom('join_requests')
			.select('group_key')
			.where('id', '=', id)
			.where('user_id', '=', s.user.id)
			.executeTakeFirst();
		await withdrawRequest(rt, s.user.id, id);
		if (r) {
			await audit(rt, {
				action: 'group.join_withdrawn',
				actor: actorOf(event),
				target: { type: 'user', id: s.user.id, name: s.user.name },
				details: { group: r.group_key }
			});
			rt.bus.publish({ type: 'requests-changed', groups: [r.group_key] });
		}
		return { ok: true };
	}
};
