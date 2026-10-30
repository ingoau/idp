// SvelteKit side of the admin UI: the layout load, the action wrapper (sudo window, friendly
// errors) and the actions every admin page shares, so the Cmd-K palette can run them anywhere.
import { fail, type RequestEvent, type ServerLoadEvent, type ActionFailure } from '@sveltejs/kit';
import { actorOf, needsSudo, requireAdmin, sudoRemaining } from './guard.ts';
import { audit, type Actor } from '../services/audit.ts';
import {
	DirectoryError,
	addMember,
	getUser,
	removeMember,
	setAttribute,
	allApps
} from '../services/directory.ts';
import {
	createSetupLink,
	deleteUser,
	disableUser,
	enableUser,
	extendGrace,
	inviteUser,
	renameUser,
	resetMfa,
	signOutEverywhere
} from '../services/accounts.ts';
import { decideRequest } from '../services/requests.ts';
import { retryDelivery } from '../services/webhooks.ts';
import { untrustedForward } from '../http.ts';
import { retryEmail } from '../services/email.ts';
import { ConfigWriteError } from '../config/writer.ts';
import { wouldRaiseRequirement } from '../auth/enrolment.ts';
import {
	dropPeopleCache,
	hasSignInMethod,
	needsYou,
	openRequest,
	peopleList
} from '../services/admin-data.ts';
import {
	allowRedirect,
	dismissRedirectBlock,
	reloadConfig,
	revealSecret,
	rotateSecret,
	setConfigValue
} from '../services/admin-ops.ts';

export function adminActor(event: RequestEvent): Actor {
	return actorOf(event, 'admin-ui');
}

export async function adminLayout(event: ServerLoadEvent) {
	const s = requireAdmin(event);
	const { rt } = event.locals;
	event.depends(
		'live:membership-changed',
		'live:requests-changed',
		'live:user-changed',
		'live:config-changed',
		'live:security-changed',
		'live:people'
	);
	const c = rt.config;
	const people = await peopleList(rt);
	const needs = await needsYou(rt, people);
	const pending = await rt.db
		.selectFrom('join_requests')
		.innerJoin('users', 'users.id', 'join_requests.user_id')
		.select(['join_requests.id', 'join_requests.group_key', 'users.name', 'users.id as user_id'])
		.where('join_requests.status', '=', 'pending')
		.where('join_requests.expires_at', '>', Date.now())
		.execute();
	const addr = rt.feature('http.lastAddress', () => ({
		value: null as null | { untrustedHeaders: boolean; peer: string; viaProxy: boolean }
	})).value;
	const untrusted = untrustedForward(rt);
	return {
		admin: {
			id: s.user.id,
			name: s.user.name,
			username: s.user.username,
			avatar: s.user.avatar ? `/avatar/${s.user.id}` : null
		},
		brandName: c.branding.name,
		sudoUntil: sudoRemaining(event) > 0 ? Date.now() + sudoRemaining(event) : 0,
		sudoWindowMin: Math.round(c.admin.sudoWindowMs / 60e3),
		needsCount: needs.length,
		migration: !!(c.nextUrl || c.previousUrls.length),
		configOk: rt.configs.latest?.ok !== false,
		writable: c.writable,
		untrustedForward: event.locals.untrustedForward || !!addr?.untrustedHeaders || !!untrusted,
		untrustedProxy: untrusted
			? {
					peer: untrusted.peer,
					count: untrusted.count,
					header: untrusted.header,
					snippet: untrusted.snippet,
					wider: untrusted.wider ?? null
				}
			: null,
		// The Cmd-K index: small enough for a homelab, so it ships with the layout.
		index: {
			people: people.map((p) => ({
				id: p.id,
				name: p.name,
				username: p.username,
				disabled: p.disabled,
				invited: p.invited,
				needsSetup: p.needsSetup,
				hint: p.disabled
					? 'turned off'
					: p.invited
						? 'invited'
						: p.needsSetup
							? `needs ${p.required === 'strong' ? 'passkey' : 'a second step'}`
							: p.groups.slice(0, 2).join(', ')
			})),
			groups: [...c.groups.values()].map((g) => ({
				key: g.key,
				description: g.description ?? null
			})),
			apps: allApps(c).map((a) => ({
				key: a.key,
				name: a.name,
				kind: a.kind,
				icon: a.icon,
				iconUrl: a.iconUrl ?? null,
				rotatable:
					!!a.client && !a.client.public && a.client.tokenAuthMethod !== 'none' && !a.client.secret
			})),
			requests: pending.map((r) => ({
				id: r.id,
				group: r.group_key,
				name: r.name,
				userId: r.user_id
			}))
		}
	};
}

type Result = Record<string, unknown> | void;
type Failure = ActionFailure<{
	message: string;
	sudo?: boolean;
	reason?: string;
	problems?: unknown[];
}>;

/**
 * Wraps an admin form action: checks admin access, the sudo window for sensitive actions,
 * and turns domain errors into `fail(400, { message })`.
 */
export async function run(
	event: RequestEvent,
	fn: (ctx: { form: FormData; actor: Actor; groups: string[] }) => Promise<Result>,
	opts: {
		sensitive?: boolean | ((form: FormData) => boolean | Promise<boolean>);
		reason?: string | ((form: FormData) => Promise<string> | string);
	} = {}
): Promise<Result | Failure> {
	requireAdmin(event);
	const form = await event.request.formData();
	try {
		const sensitive =
			typeof opts.sensitive === 'function' ? await opts.sensitive(form) : !!opts.sensitive;
		if (sensitive && needsSudo(event)) {
			const reason =
				typeof opts.reason === 'function'
					? await opts.reason(form)
					: (opts.reason ?? 'This is a sensitive action.');
			return fail(403, { sudo: true, reason, message: 'Use your passkey to unlock this' });
		}
		const r = await fn({ form, actor: adminActor(event), groups: event.locals.groups });
		dropPeopleCache(event.locals.rt);
		return r;
	} catch (e) {
		if (e instanceof ConfigWriteError)
			return fail(400, { message: e.message, problems: e.problems });
		if (e instanceof DirectoryError) return fail(400, { message: e.message });
		throw e;
	}
}

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

async function firstName(rt: App.Locals['rt'], id: string) {
	return (await getUser(rt, id))?.name.split(' ')[0] ?? 'them';
}

function isAdminGroup(event: RequestEvent, group: string) {
	return !!event.locals.rt.config.groups.get(group)?.isAdmin;
}

/** Actions shared by every admin page. Spread into each page's `actions`. */
export const commonActions = {
	approve: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				await openRequest(event.locals.rt, str(form, 'id'));
				const r = await decideRequest(event.locals.rt, str(form, 'id'), true, actor);
				return { message: `Added to ${r.group_key}` };
			},
			{
				// The request's own group decides, not whatever the form says.
				sensitive: async (f) =>
					isAdminGroup(event, (await openRequest(event.locals.rt, str(f, 'id'))).group_key),
				reason: 'Adding someone to an admin group is a sensitive action.'
			}
		),
	deny: (event: RequestEvent) =>
		run(event, async ({ form, actor }) => {
			await decideRequest(event.locals.rt, str(form, 'id'), false, actor);
			return { message: 'Request turned down' };
		}),
	extendGrace: (event: RequestEvent) =>
		run(event, async ({ form, actor }) => {
			const days = Number(str(form, 'days') || 7);
			await extendGrace(event.locals.rt, str(form, 'user'), days, actor);
			return {
				message: `${await firstName(event.locals.rt, str(form, 'user'))} has ${days} more days`
			};
		}),
	setupLink: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const rt = event.locals.rt;
				const id = str(form, 'user');
				const u = await getUser(rt, id);
				if (!u) throw new DirectoryError('That person no longer exists');
				// A setup link lets whoever holds it add a password or passkey for 7 days, so it's
				// only for people with no way in yet. Anyone who can already sign in gets a reset
				// link instead: short-lived, asks for their second step, signs out other sessions.
				const purpose = (await hasSignInMethod(rt, id)) ? 'reset' : 'setup';
				const link = await createSetupLink(rt, id, { purpose, actor, email: true });
				await rt.db
					.updateTable('help_requests')
					.set({ resolved_at: Date.now(), resolved_by: actor.id })
					.where('user_id', '=', id)
					.where('resolved_at', 'is', null)
					.execute();
				return {
					link: {
						...link,
						title: `${purpose === 'reset' ? 'Reset' : 'Setup'} link for ${u.name.split(' ')[0]}`,
						email: u.email,
						emailVerified: !!u.email_verified,
						purpose
					}
				};
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Sending ${await firstName(event.locals.rt, str(f, 'user'))} a setup link is a sensitive action.`
			}
		),
	resetLink: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const rt = event.locals.rt;
				const u = await getUser(rt, str(form, 'user'));
				if (!u) throw new DirectoryError('That person no longer exists');
				const link = await createSetupLink(rt, u.id, { purpose: 'reset', actor, email: true });
				return {
					link: {
						...link,
						title: `Reset link for ${u.name.split(' ')[0]}`,
						email: u.email,
						emailVerified: !!u.email_verified,
						purpose: 'reset'
					}
				};
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Sending ${await firstName(event.locals.rt, str(f, 'user'))} a password reset link is a sensitive action.`
			}
		),
	signOutAll: (event: RequestEvent) =>
		run(event, async ({ form, actor }) => {
			const n = await signOutEverywhere(event.locals.rt, str(form, 'user'), actor);
			return { message: `Signed out of ${n} ${n === 1 ? 'session' : 'sessions'}` };
		}),
	disable: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				await disableUser(event.locals.rt, str(form, 'user'), actor);
				return { message: 'Turned off and signed out everywhere' };
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Turning off ${await firstName(event.locals.rt, str(f, 'user'))}’s account is a sensitive action.`
			}
		),
	enable: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				await enableUser(event.locals.rt, str(form, 'user'), actor);
				return { message: 'Turned back on' };
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Turning ${await firstName(event.locals.rt, str(f, 'user'))}’s account back on is a sensitive action.`
			}
		),
	deleteUser: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				if (str(form, 'user') === actor.id)
					throw new DirectoryError('You can’t delete your own account from here');
				await deleteUser(event.locals.rt, str(form, 'user'), actor);
				return { message: 'Deleted', deleted: true };
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Deleting ${await firstName(event.locals.rt, str(f, 'user'))}’s account is a sensitive action.`
			}
		),
	resetMfa: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				await resetMfa(event.locals.rt, str(form, 'user'), actor);
				return { message: 'Passkeys, authenticator app and recovery codes removed' };
			},
			{
				sensitive: true,
				reason: async (f) =>
					`Resetting ${await firstName(event.locals.rt, str(f, 'user'))}’s sign-in methods is a sensitive action.`
			}
		),
	rename: (event: RequestEvent) =>
		run(event, async ({ form, actor }) => {
			await renameUser(event.locals.rt, str(form, 'user'), str(form, 'username'), actor);
			return { message: `Now @${str(form, 'username').toLowerCase()}` };
		}),
	addMember: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const rt = event.locals.rt;
				const group = str(form, 'group');
				const users = form.getAll('user').map(String).filter(Boolean);
				let added = 0;
				for (const u of users)
					if (await addMember(rt, u, group, { source: 'manual', actor })) added++;
				return { message: users.length === 1 ? `Added to ${group}` : `Added ${added} to ${group}` };
			},
			{
				sensitive: (f) => isAdminGroup(event, str(f, 'group')),
				reason: 'Changing who’s in an admin group is a sensitive action.'
			}
		),
	removeMember: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				await removeMember(event.locals.rt, str(form, 'user'), str(form, 'group'), { actor });
				return { message: `Removed from ${str(form, 'group')}` };
			},
			{
				sensitive: (f) => isAdminGroup(event, str(f, 'group')),
				reason: 'Changing who’s in an admin group is a sensitive action.'
			}
		),
	checkRaise: (event: RequestEvent) =>
		run(event, async ({ form }) => {
			const level = await wouldRaiseRequirement(
				event.locals.rt,
				str(form, 'user'),
				str(form, 'group')
			);
			return { raise: level };
		}),
	setAttribute: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const key = str(form, 'key');
				const a = event.locals.rt.config.attributes.get(key);
				const raw =
					a?.type === 'bool'
						? form.get('value') === 'true' || form.get('value') === 'on'
						: form.get('value');
				await setAttribute(event.locals.rt, str(form, 'user'), key, raw, actor);
				return { message: `${a?.label ?? key} saved` };
			},
			{
				// Attributes people can't edit themselves are the ones apps trust (e.g. an
				// app-admin flag), so changing them needs the sudo window.
				sensitive: (f) => !event.locals.rt.config.attributes.get(str(f, 'key'))?.user_editable,
				reason:
					'Changing this setting can change what someone may do in an app, so it’s a sensitive action.'
			}
		),
	invite: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const rt = event.locals.rt;
				const groups = form
					.getAll('groups')
					.map(String)
					.filter((g) => rt.config.groups.has(g));
				const input = {
					username: str(form, 'username'),
					name: str(form, 'name'),
					email: str(form, 'email') || null,
					groups
				};
				const r = await inviteUser(rt, input, actor, { email: true });
				const { requiredLevel } = await import('../services/directory.ts');
				const req = requiredLevel(rt.config, groups);
				return {
					invited: {
						id: r.id,
						url: r.url,
						expiresAt: r.expiresAt,
						emailed: r.emailed,
						username: input.username.toLowerCase(),
						name: input.name || input.username,
						email: input.email,
						groups,
						level: req.level,
						because: req.because?.name ?? null
					}
				};
			},
			{
				sensitive: (f) => f.getAll('groups').some((g) => isAdminGroup(event, String(g))),
				reason: 'Inviting someone into an admin group is a sensitive action.'
			}
		),
	rotate: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const g = await rotateSecret(event.locals.rt, str(form, 'client'), actor);
				return {
					message: `New secret (generation ${g}). The old one works for 24 hours.`,
					rotated: g
				};
			},
			{
				sensitive: true,
				reason: (f) =>
					`Rotating the ${event.locals.rt.config.clients.get(str(f, 'client'))?.name ?? 'app'} secret is a sensitive action.`
			}
		),
	reveal: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor }) => {
				const secret = await revealSecret(event.locals.rt, str(form, 'client'), actor);
				return { secret };
			},
			{
				sensitive: true,
				reason: (f) =>
					`Showing the ${event.locals.rt.config.clients.get(str(f, 'client'))?.name ?? 'app'} secret is a sensitive action.`
			}
		),
	allowRedirect: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor, groups }) => {
				const file = await allowRedirect(
					event.locals.rt,
					str(form, 'client'),
					str(form, 'uri'),
					actor,
					groups
				);
				return { message: `Added to ${file}` };
			},
			{
				sensitive: true,
				reason: 'Adding an allowed address edits config, which is a sensitive action.'
			}
		),
	dismissRedirect: (event: RequestEvent) =>
		run(event, async ({ form }) => {
			await dismissRedirectBlock(event.locals.rt, Number(str(form, 'id')));
			return { message: 'Dismissed' };
		}),
	reload: (event: RequestEvent) =>
		run(event, async ({ actor }) => {
			const s = await reloadConfig(event.locals.rt, actor);
			return {
				message: s.ok ? 'Config reloaded' : 'Config has a problem; still running the last good one',
				ok: s.ok
			};
		}),
	setConfig: (event: RequestEvent) =>
		run(
			event,
			async ({ form, actor, groups }) => {
				const section = str(form, 'section') === 'groups' ? 'groups' : 'clients';
				const file = await setConfigValue(
					event.locals.rt,
					section,
					str(form, 'key'),
					str(form, 'field'),
					str(form, 'value'),
					actor,
					groups
				);
				return { message: `Saved to ${file}` };
			},
			{ sensitive: true, reason: 'Editing config is a sensitive action.' }
		),
	retryEmail: (event: RequestEvent) =>
		run(event, async ({ form, actor }) => {
			const id = str(form, 'id');
			const ok = await retryEmail(event.locals.rt, id);
			if (!ok)
				throw new DirectoryError(
					'That email can’t be sent again. Send a new code or link instead.'
				);
			await audit(event.locals.rt, { action: 'email.retried', actor, details: { id } });
			return { message: 'Retrying' };
		}),
	retryWebhook: (event: RequestEvent) =>
		run(event, async ({ form }) => {
			await retryDelivery(event.locals.rt, str(form, 'id'));
			return { message: 'Retrying' };
		})
};
