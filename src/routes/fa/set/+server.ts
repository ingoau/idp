// Sets the forward-auth cookie for another domain, served from idp's host under it. Takes a
// single-use, short-lived handoff code (never the cookie value itself).
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { FA_COOKIE, safeReturnTo, takeFaHandoff } from '#lib/server/forwardauth/verify.ts';

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const { rt } = locals;
	const h = takeFaHandoff(rt, url.searchParams.get('c') ?? '', {
		ip: locals.ip,
		userAgent: locals.userAgent
	});
	const rd = h ? safeReturnTo(rt, h.rd) : null;
	if (!h || !rd) error(400, 'This link is no good any more.');
	const host = url.hostname;
	const d = rt.config.forwardAuth.domains.find((x) => x.host === host);
	if (!d) error(400, 'Unknown domain');
	cookies.set(FA_COOKIE, h.token, {
		path: '/',
		domain: d.domain,
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 12 * 3600,
		encode: (v) => v
	});
	redirect(303, rd, { external: true });
};
