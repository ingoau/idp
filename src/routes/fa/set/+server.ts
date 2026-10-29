// Sets the forward-auth cookie for another domain, served from idp's host under it. Takes a
// single-use, short-lived handoff code (never the cookie value itself), bound to the browser
// that finished signing in by a nonce cookie: seen here directly when sign-in ran on this
// host, otherwise confirmed by a round trip through /fa/confirm on the main host.
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	FA_COOKIE,
	FA_NONCE,
	FA_NONCE2,
	redeemFaHandoff,
	safeReturnTo
} from '#lib/server/forwardauth/verify.ts';

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const { rt } = locals;
	const code = url.searchParams.get('c') ?? '';
	const host = url.hostname;
	const d = rt.config.forwardAuth.domains.find((x) => x.host === host);
	if (!d) error(400, 'Unknown domain');
	const secure = url.protocol === 'https:';
	const step = redeemFaHandoff(rt, code, {
		nonce: cookies.get(FA_NONCE),
		n2: cookies.get(FA_NONCE2)
	});
	if (step.kind === 'confirm') {
		cookies.set(FA_NONCE2, step.n2, {
			path: '/fa',
			httpOnly: true,
			sameSite: 'lax',
			secure,
			maxAge: 120
		});
		redirect(303, `${rt.config.url}/fa/confirm?c=${encodeURIComponent(code)}`, { external: true });
	}
	const rd = step.kind === 'done' ? safeReturnTo(rt, step.rd) : null;
	if (step.kind !== 'done' || !rd) error(400, 'This link is no good any more.');
	cookies.delete(FA_NONCE, { path: '/fa' });
	cookies.delete(FA_NONCE2, { path: '/fa' });
	cookies.set(FA_COOKIE, step.token, {
		path: '/',
		domain: d.domain,
		httpOnly: true,
		sameSite: 'lax',
		secure,
		maxAge: 12 * 3600,
		encode: (v) => v
	});
	redirect(303, rd, { external: true });
};
