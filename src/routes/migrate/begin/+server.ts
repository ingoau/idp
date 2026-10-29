// New host: hand out a state, then send the browser to the old host to prove who it is.
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { migrationInfo, originOf, roleOf, STATE_COOKIE } from '#lib/server/migration/index.ts';
import { newState, stateCookieOptions } from '#lib/server/migration/handoff.ts';

export const GET: RequestHandler = ({ locals, url, cookies }) => {
	const c = locals.rt.config;
	const info = migrationInfo(c);
	if (info.phase === 'none' || !info.newUrl) error(404, 'Nothing is moving right now');
	if (roleOf(c, url.origin) !== 'new')
		redirect(303, `${info.newUrl}/migrate/begin`, { external: true });
	const from = url.searchParams.get('from');
	const old = info.oldUrls.find((u) => originOf(u) === from) ?? info.oldUrls[0];
	if (!old) error(404, 'Nothing is moving right now');
	const state = newState();
	cookies.set(STATE_COOKIE, state, stateCookieOptions(locals.rt));
	redirect(303, `${old}/migrate/start?state=${encodeURIComponent(state)}`, { external: true });
};
