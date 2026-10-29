// The main host vouches for a forward-auth handoff: only the browser that finished signing in
// (it holds the nonce cookie set then) can send /fa/set on another domain's idp host onwards.
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { FA_NONCE, confirmFaHandoff } from '#lib/server/forwardauth/verify.ts';

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const { rt } = locals;
	const code = url.searchParams.get('c') ?? '';
	const base = confirmFaHandoff(rt, code, cookies.get(FA_NONCE));
	if (!base) error(400, 'This link is no good any more.');
	cookies.delete(FA_NONCE, { path: '/fa' });
	redirect(303, `${base}/fa/set?c=${encodeURIComponent(code)}`, { external: true });
};
