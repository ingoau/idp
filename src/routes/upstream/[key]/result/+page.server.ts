// The screens an upstream round trip can end on: not allowed, no account, someone else's
// account, re-confirm, errors, and "Link your GitHub?".
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { clearResult, readResult, tryAnotherWay } from '#lib/server/upstreams/web.ts';
import {
	createLink,
	linkedElsewhere,
	syncGroups,
	touchLink
} from '#lib/server/upstreams/service.ts';
import type { Identity } from '#lib/server/upstreams/rules.ts';

export const load: PageServerLoad = async ({ locals, params, cookies }) => {
	const { rt, session } = locals;
	const res = readResult(rt, cookies);
	if (!res || res.k !== params.key) redirect(303, '/signin');
	const up = rt.config.upstreams.get(params.key);
	return {
		kind: res.kind,
		upstream: {
			key: params.key,
			name: up?.displayName ?? params.key,
			type: up?.type ?? 'oidc',
			icon: up?.icon ?? (up?.type === 'github' ? 'github' : undefined)
		},
		login: res.login,
		ref: res.ref ?? null,
		returnTo: res.r,
		tryAnother: tryAnotherWay(res.r),
		retry: `/upstream/${params.key}/start?return_to=${encodeURIComponent(res.r)}`,
		groups: res.link?.groups ?? [],
		linkFor:
			res.link && session?.user.id === res.link.uid
				? { username: session.user.username, name: session.user.name }
				: null
	};
};

export const actions: Actions = {
	link: async ({ locals, params, cookies }) => {
		const { rt, session } = locals;
		const res = readResult(rt, cookies);
		const up = rt.config.upstreams.get(params.key);
		if (!res || res.kind !== 'link' || !res.link || !up) redirect(303, '/profile');
		if (!session || session.user.id !== res.link.uid)
			return fail(403, { error: 'You were signed out in the meantime. Sign in and try again.' });
		const id: Identity = {
			subject: res.link.subject,
			login: res.link.login,
			email: res.link.email,
			emailVerified: false,
			name: res.link.name,
			orgs: [],
			teams: [],
			groups: [],
			claims: {}
		};
		if (await linkedElsewhere(rt, up, id, session.user.id))
			return fail(409, {
				error: `That ${up.displayName} account is already linked to someone else.`
			});
		await createLink(rt, up, id, session.user.id, {
			id: session.user.id,
			name: session.user.name,
			ip: locals.ip,
			userAgent: locals.userAgent,
			via: 'portal'
		});
		await syncGroups(rt, up, session.user.id, res.link.groups);
		await touchLink(rt, up, id);
		clearResult(cookies);
		redirect(303, res.r, { external: true });
	}
};
