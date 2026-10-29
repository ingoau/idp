// GET /upstream/<key>/start?return_to=<path>[&link=1][&resync=1]: off to the provider.
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { safeReturnTo } from '#lib/server/forwardauth/verify.ts';
import { upstreamFor } from '#lib/server/upstreams/service.ts';
import { authorizationUrl, newChecks } from '#lib/server/upstreams/providers.ts';
import { setFlow, setResult } from '#lib/server/upstreams/web.ts';
import { audit } from '#lib/server/services/audit.ts';

export const GET: RequestHandler = async ({ locals, params, url, cookies }) => {
	const { rt, session } = locals;
	const up = upstreamFor(rt, params.key);
	if (!up) error(404, 'There’s no sign-in option by that name.');
	const returnTo = safeReturnTo(rt, url.searchParams.get('return_to')) ?? '/';
	const link = url.searchParams.get('link') === '1';
	const resync =
		url.searchParams.get('resync') === '1' && !!session && session.session.upstream === up.key;
	if (link && !session)
		redirect(303, `/signin?return_to=${encodeURIComponent(url.pathname + url.search)}`);

	const checks = newChecks();
	let target: URL;
	try {
		target = await authorizationUrl(rt, up, checks, { silent: resync });
	} catch (e) {
		rt.log.error({ err: e, upstream: up.key }, 'upstream sign-in could not start');
		const ref = await audit(rt, {
			action: 'upstream.error',
			actor: {
				id: session?.user.id ?? null,
				name: session?.user.name ?? null,
				ip: locals.ip,
				via: 'sign-in'
			},
			details: {
				upstream: up.key,
				stage: 'start',
				message: e instanceof Error ? e.message : String(e)
			},
			ref: true
		});
		setResult(rt, cookies, {
			k: up.key,
			kind: 'error',
			r: returnTo,
			login: null,
			ref: ref ?? undefined
		});
		redirect(303, `/upstream/${up.key}/result`);
	}
	setFlow(rt, cookies, {
		k: up.key,
		...checks,
		r: returnTo,
		link,
		resync,
		uid: session?.user.id ?? null
	});
	redirect(303, target.href, { external: true });
};
