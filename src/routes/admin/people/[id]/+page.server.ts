import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import {
	appsFor,
	attributeValues,
	getUser,
	groupsGranting,
	type AttrValue
} from '#lib/server/services/directory.ts';
import { renameWarnings } from '#lib/server/services/accounts.ts';
import { activity, hasSignInMethod, personRowFor } from '#lib/server/services/admin-data.ts';
import { enrolmentState } from '#lib/server/auth/enrolment.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends(
		'live:user-changed',
		'live:membership-changed',
		'live:requests-changed',
		'live:security-changed',
		'live:sessions-changed'
	);
	const { rt } = event.locals;
	const c = rt.config;
	const u = await getUser(rt, event.params.id);
	if (!u) error(404, 'That person doesn’t exist (any more)');
	const [row, mems, reqs, attrs, passkeys, totp, recovery, links, sessions, enrol, recent] =
		await Promise.all([
			personRowFor(rt, u),
			rt.db
				.selectFrom('memberships')
				.leftJoin('users as by', 'by.id', 'memberships.added_by')
				.select([
					'memberships.group_key',
					'memberships.source',
					'memberships.upstream',
					'memberships.added_at',
					'by.name as by_name'
				])
				.where('memberships.user_id', '=', u.id)
				.execute(),
			rt.db
				.selectFrom('join_requests')
				.select(['id', 'group_key', 'created_at'])
				.where('user_id', '=', u.id)
				.where('status', '=', 'pending')
				.where('expires_at', '>', Date.now())
				.execute(),
			attributeValues(rt, u.id),
			rt.db
				.selectFrom('passkeys')
				.select(['name', 'created_at', 'last_used_at', 'device_type', 'uv'])
				.where('user_id', '=', u.id)
				.orderBy('created_at')
				.execute(),
			rt.db.selectFrom('totp').select('created_at').where('user_id', '=', u.id).executeTakeFirst(),
			rt.db.selectFrom('recovery_codes').select(['used_at']).where('user_id', '=', u.id).execute(),
			rt.db
				.selectFrom('upstream_links')
				.select(['upstream', 'login', 'linked_at'])
				.where('user_id', '=', u.id)
				.execute(),
			rt.db
				.selectFrom('sessions')
				.select('id')
				.where('user_id', '=', u.id)
				.where('revoked_at', 'is', null)
				.where('expires_at', '>', Date.now())
				.execute(),
			enrolmentState(rt, u),
			activity(rt, { person: u.id, limit: 6 })
		]);
	const groups = row.groups;
	const apps = appsFor(c, groups).filter((a) => a.kind !== 'ldap' && a.kind !== 'bookmark');
	const attrFile = [...c.attributes.values()][0]?.source?.file ?? null;
	return {
		/** Whether "send a link" makes a reset link (can sign in) or a setup link. */
		canSignIn: await hasSignInMethod(rt, u.id),
		person: {
			...row,
			email: u.email,
			emailVerified: !!u.email_verified,
			createdAt: u.created_at,
			passwordSetAt: u.password_set_at,
			hasPassword: !!u.password_hash,
			self: u.id === event.locals.session!.user.id
		},
		memberships: mems
			.filter((m) => c.groups.has(m.group_key))
			.map((m) => ({
				group: m.group_key,
				source: m.source,
				// A membership can be synced by several upstreams (stored as a comma-separated list).
				upstream: m.upstream
					? m.upstream
							.split(',')
							.map((k) => c.upstreams.get(k)?.displayName ?? k)
							.join(' and ')
					: null,
				addedAt: m.added_at,
				by: m.by_name,
				isAdmin: !!c.groups.get(m.group_key)?.isAdmin
			})),
		orphaned: mems.filter((m) => !c.groups.has(m.group_key)).map((m) => m.group_key),
		requests: reqs.map((r) => ({ id: r.id, group: r.group_key, at: r.created_at })),
		allGroups: [...c.groups.values()].map((g) => ({
			key: g.key,
			description: g.description ?? null,
			isAdmin: g.isAdmin
		})),
		attributes: [...c.attributes.values()].map((a) => ({
			key: a.key,
			label: a.label ?? a.key,
			type: a.type,
			values: a.values ?? null,
			unit: a.unit ?? null,
			userEditable: !!a.user_editable,
			value: attrs[a.key] as AttrValue
		})),
		attrFile,
		apps: apps.map((a) => ({
			key: a.key,
			name: a.name,
			icon: a.icon,
			iconUrl: a.iconUrl ?? null,
			level: a.level,
			via: groupsGranting(c, a).filter((g) => groups.includes(g))
		})),
		passkeys: passkeys.map((p) => ({
			name: p.name,
			createdAt: p.created_at,
			lastUsedAt: p.last_used_at,
			synced: p.device_type === 'multiDevice',
			uv: !!p.uv
		})),
		totpSince: totp?.created_at ?? null,
		recoveryLeft: recovery.filter((r) => !r.used_at).length,
		recoveryTotal: recovery.length,
		upstreams: links.map((l) => ({
			name: c.upstreams.get(l.upstream)?.displayName ?? l.upstream,
			login: l.login,
			at: l.linked_at
		})),
		sessions: sessions.length,
		enrol: {
			needed: enrol.needed,
			required: enrol.required,
			because: enrol.because?.name ?? null,
			graceEndsAt: enrol.graceEndsAt,
			daysLeft: enrol.daysLeft,
			mandatory: enrol.mandatory
		},
		recent,
		renameWarnings: renameWarnings(rt),
		smtp: !!c.smtp
	};
};
