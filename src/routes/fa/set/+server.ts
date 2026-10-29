// Sets the forward-auth cookie for another domain, served from idp's host under it.
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { verifyToken } from '#lib/server/crypto.ts';
import { FA_COOKIE, safeReturnTo } from '#lib/server/forwardauth/verify.ts';

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const { rt } = locals;
	const t = url.searchParams.get('t') ?? '';
	const rd = safeReturnTo(rt, url.searchParams.get('rd'));
	if (!rd || !verifyToken(rt.keys, t)) error(400, 'This link is no good any more.');
	const host = url.hostname;
	const d = rt.config.forwardAuth.domains.find((x) => x.host === host);
	if (!d) error(400, 'Unknown domain');
	cookies.set(FA_COOKIE, t, { path: '/', domain: d.domain, httpOnly: true, sameSite: 'lax', secure: url.protocol === 'https:', maxAge: 12 * 3600, encode: (v) => v });
	redirect(303, rd, { external: true });
};
