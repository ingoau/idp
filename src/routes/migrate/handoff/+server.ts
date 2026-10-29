// New host: redeem the one-time code the old host POSTed. In production the raw HTTP layer
// answers this first (the cross-site POST would fail SvelteKit's CSRF check); same logic.
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { STATE_COOKIE } from '#lib/server/migration/index.ts';
import {
	AFTER_HANDOFF,
	completeHandoff,
	stateCookieOptions
} from '#lib/server/migration/handoff.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';

export const POST: RequestHandler = async ({ locals, url, cookies, request }) => {
	const form = await request.formData().catch(() => new FormData());
	const r = await completeHandoff(locals.rt, {
		origin: url.origin,
		code: String(form.get('code') ?? ''),
		state: String(form.get('state') ?? ''),
		cookieState: cookies.get(STATE_COOKIE),
		ip: locals.ip,
		userAgent: locals.userAgent
	});
	const o = stateCookieOptions(locals.rt);
	cookies.delete(STATE_COOKIE, { path: o.path, secure: o.secure, sameSite: o.sameSite });
	if ('error' in r) redirect(303, `${AFTER_HANDOFF}?e=${r.error}`);
	setSessionCookie(locals.rt, cookies, r.token, true);
	redirect(303, AFTER_HANDOFF);
};
