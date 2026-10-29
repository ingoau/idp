import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import {
	addMember,
	allApps,
	appAllowed,
	canManage,
	DirectoryError,
	removeMember
} from '#lib/server/services/directory.ts';
import { createInvite } from '#lib/server/services/accounts.ts';
import { wouldRaiseRequirement } from '#lib/server/auth/enrolment.ts';
import { actorOf, needsSudo, requireAdminLevel } from '#lib/server/web/guard.ts';

function guard(event: RequestEvent) {
	const s = requireAdminLevel(event);
	const { rt, perms } = event.locals;
	const group = rt.config.groups.get(event.params.key);
	if (!group) error(404, 'There’s no group with that name');
	if (!canManage(perms, group.key)) error(403, 'You can’t manage this group');
	return { s, rt, group };
}

/** Changing who's in an admin group needs the sudo window, for managers too. */
function sudoFor(event: RequestEvent, group: { key: string; isAdmin?: boolean }) {
	if (!group.isAdmin || !needsSudo(event)) return null;
	return fail(403, {
		sudo: true,
		minutes: Math.round(event.locals.rt.config.admin.sudoWindowMs / 60e3),
		error: `Changing who’s in ${group.key} is a sensitive action.`
	});
}

export const load: PageServerLoad = async (event) => {
	const { rt, group } = guard(event);
	event.depends('live:membership-changed', 'live:user-changed', 'live:config-changed');
	const c = rt.config;
	const [members, everyone] = await Promise.all([
		rt.db
			.selectFrom('memberships')
			.innerJoin('users', 'users.id', 'memberships.user_id')
			.select([
				'users.id',
				'users.name',
				'users.username',
				'users.avatar',
				'users.disabled_at',
				'memberships.source',
				'memberships.upstream',
				'memberships.added_at'
			])
			.where('memberships.group_key', '=', group.key)
			.orderBy('users.name')
			.execute(),
		rt.db
			.selectFrom('users')
			.select(['id', 'name', 'username'])
			.where('disabled_at', 'is', null)
			.orderBy('name')
			.execute()
	]);
	const inGroup = new Set(members.map((m) => m.id));
	return {
		group: {
			key: group.key,
			description: group.description ?? null,
			apps: allApps(c)
				.filter((a) => !a.hidden && appAllowed(a).includes(group.key))
				.map((a) => a.name)
		},
		members: members.map((m) => ({
			id: m.id,
			name: m.name,
			username: m.username,
			avatar: m.avatar ? `/avatar/${m.id}` : null,
			disabled: !!m.disabled_at,
			synced: m.source === 'upstream',
			syncedFrom:
				m.source === 'upstream'
					? (c.upstreams.get(m.upstream ?? '')?.displayName ?? 'another sign-in')
					: null,
			addedAt: m.added_at
		})),
		candidates: everyone.filter((u) => !inGroup.has(u.id)),
		canInvite: event.locals.perms.invites.has(group.key)
	};
};

export const actions: Actions = {
	/** What adding someone would mean for them, before it happens. */
	preview: async (event) => {
		const { rt, group } = guard(event);
		const userId = String((await event.request.formData()).get('user') ?? '');
		const user = await rt.db
			.selectFrom('users')
			.select(['id', 'name'])
			.where('id', '=', userId)
			.executeTakeFirst();
		if (!user) return fail(404, { error: 'No such person' });
		return { preview: { userId, level: await wouldRaiseRequirement(rt, userId, group.key) } };
	},
	add: async (event) => {
		const { rt, group } = guard(event);
		const userId = String((await event.request.formData()).get('user') ?? '');
		const user = await rt.db
			.selectFrom('users')
			.select(['id', 'name', 'disabled_at'])
			.where('id', '=', userId)
			.executeTakeFirst();
		if (!user || user.disabled_at) return fail(404, { error: 'No such person' });
		const sudo = sudoFor(event, group);
		if (sudo) return sudo;
		try {
			await addMember(rt, userId, group.key, { source: 'manual', actor: actorOf(event) });
		} catch (e) {
			if (e instanceof DirectoryError) return fail(400, { error: e.message });
			throw e;
		}
		return { added: user.name };
	},
	remove: async (event) => {
		const { rt, group } = guard(event);
		const userId = String((await event.request.formData()).get('user') ?? '');
		const row = await rt.db
			.selectFrom('memberships')
			.select('source')
			.where('user_id', '=', userId)
			.where('group_key', '=', group.key)
			.executeTakeFirst();
		if (!row) return fail(404, { error: 'They’re not in this group' });
		if (row.source === 'upstream')
			return fail(403, {
				error: 'This membership comes from another sign-in, so it can’t be removed here'
			});
		const sudo = sudoFor(event, group);
		if (sudo) return sudo;
		try {
			await removeMember(rt, userId, group.key, { actor: actorOf(event) });
		} catch (e) {
			if (e instanceof DirectoryError) return fail(409, { error: e.message });
			throw e;
		}
		return { removed: true };
	},
	invite: async (event) => {
		const { rt, group } = guard(event);
		if (!event.locals.perms.invites.has(group.key))
			return fail(403, { error: 'You can’t invite people to this group' });
		const inv = await createInvite(rt, [group.key], {
			actor: actorOf(event),
			maxUses: 1,
			ttlMs: 7 * 86400e3
		});
		return { invite: { url: inv.url, expiresAt: inv.expiresAt } };
	}
};
