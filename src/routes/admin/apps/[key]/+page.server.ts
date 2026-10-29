import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { allApps, appAllowed, inAllowed } from '#lib/server/services/directory.ts';
import { activity, appSummary, changedInLatest } from '#lib/server/services/admin-data.ts';
import { redirectFix, secretInfo } from '#lib/server/services/admin-ops.ts';
import { clientGeneration } from '#lib/server/oidc/provider.ts';
import { serviceDn } from '#lib/server/ldap/directory.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:config-changed', 'live:activity');
	const { rt } = event.locals;
	const c = rt.config;
	const key = decodeURIComponent(event.params.key);
	const app = allApps(c).find((a) => a.key === key);
	if (!app) error(404, `There’s no app called ${key}. Apps are defined in config.`);
	const cl = app.client;
	const rule = app.rule;

	const blocks = cl
		? (
				await rt.db
					.selectFrom('redirect_blocks')
					.selectAll()
					.where('client_key', '=', cl.key)
					.where('resolved_at', 'is', null)
					.orderBy('last_at', 'desc')
					.execute()
			)
				.filter((b) => !cl.redirectUris.includes(b.uri))
				.map((b) => ({
					id: b.id,
					uri: b.uri,
					count: b.count,
					lastAt: b.last_at,
					firstAt: b.first_at,
					ref: b.ref,
					...redirectFix(rt, cl.key, b.uri)
				}))
		: [];
	const state = cl
		? await rt.db
				.selectFrom('client_state')
				.selectAll()
				.where('client_key', '=', cl.key)
				.executeTakeFirst()
		: undefined;
	const gen = cl ? await clientGeneration(rt, cl.key) : null;
	const memberships = await rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.select(['users.id', 'memberships.group_key'])
		.where('users.disabled_at', 'is', null)
		.execute();
	const allowed = appAllowed(app);
	const users = allowed.includes('*')
		? Number(
				(
					await rt.db
						.selectFrom('users')
						.select(rt.db.fn.countAll<number>().as('n'))
						.where('disabled_at', 'is', null)
						.executeTakeFirst()
				)?.n ?? 0
			)
		: new Set(memberships.filter((m) => inAllowed(allowed, [m.group_key])).map((m) => m.id)).size;
	const recent = cl ? await activity(rt, { app: cl.key, limit: 5 }) : [];
	const scopes = cl?.scopes ?? [];

	return {
		app: {
			...appSummary(app),
			description: app.description ?? null,
			url: app.url ?? null,
			changed: changedInLatest(rt).has(app.key),
			users
		},
		client: cl
			? {
					key: cl.key,
					id: cl.id,
					previousIds: cl.ids.filter((i) => i !== cl.id),
					type: cl.type,
					public: cl.public || cl.tokenAuthMethod === 'none',
					tokenAuthMethod: cl.tokenAuthMethod,
					secret: secretInfo(rt, cl.key),
					generation: gen?.generation ?? 1,
					prevGeneration: gen?.prev ?? null,
					prevValidUntil:
						state?.prev_valid_until && state.prev_valid_until > Date.now()
							? state.prev_valid_until
							: null,
					lastLoginAt: state?.last_login_at ?? null,
					redirectUris: cl.redirectUris,
					postLogoutRedirectUris: cl.postLogoutRedirectUris,
					backchannel: cl.backchannelLogoutUri ?? null,
					consent: cl.consent,
					scopes,
					attributes: cl.attributes,
					url: cl.url ?? null,
					maxAge: cl.maxAgeMs ?? null,
					ldapDn: cl.type === 'ldap' ? serviceDn(c, cl.key) : null
				}
			: null,
		rule: rule
			? {
					host: rule.host,
					paths: rule.paths,
					bypass: rule.bypass,
					basicAuth: rule.basicAuth,
					userHeader: rule.userHeader,
					client: rule.client ?? null
				}
			: null,
		blocks,
		issuer: c.url,
		ldap: {
			enabled: c.ldap.enabled,
			baseDn: c.ldap.baseDn,
			port: c.ldap.plain?.port ?? null,
			ldapsPort: c.ldap.ldaps?.port ?? null,
			host: new URL(c.url).hostname
		},
		brand: c.branding.name,
		writable: c.writable,
		groupKeys: [...c.groups.keys()],
		attributeKeys: [...c.attributes.keys()],
		categories: c.portal.categories,
		recent
	};
};
