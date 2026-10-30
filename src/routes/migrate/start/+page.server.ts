// Old host: sign in here (as before), then hand the session over to the new address.
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { createHandoff, migrationInfo, roleOf } from '#lib/server/migration/index.ts';
import { factorChangeNeeds } from '#lib/server/web/setup.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	const { rt } = locals;
	const info = migrationInfo(rt.config);
	if (info.phase === 'none' || !info.newUrl) error(404, 'Nothing is moving right now');
	const newHost = new URL(info.newUrl).host;
	const role = roleOf(rt.config, url.origin);
	if (role === 'new') redirect(303, '/migrate/passkey');
	if (role !== 'old') error(404, 'Nothing is moving right now');
	if (!info.oldRpIds.length)
		return { stage: 'carries-over' as const, newHost, newUrl: info.newUrl };

	const state = url.searchParams.get('state');
	if (!state || !/^[A-Za-z0-9_-]{16,64}$/.test(state))
		redirect(303, `${info.newUrl}/migrate/begin?from=${encodeURIComponent(url.origin)}`, {
			external: true
		});
	const s = locals.session;
	if (!s) {
		// Before cutover the old host is still the main one: sign in the usual way.
		if (info.phase === 'prepare')
			redirect(303, `/signin?return_to=${encodeURIComponent(url.pathname + url.search)}`);
		return { stage: 'signin' as const, newHost, oldHost: url.host };
	}
	// The new address will let this session add a passkey, so it must be a fresh sign-in.
	const need = await factorChangeNeeds(rt, s);
	if (need) {
		if (info.phase === 'prepare')
			redirect(
				303,
				`/signin?return_to=${encodeURIComponent(url.pathname + url.search)}&level=${need}&fresh=1`
			);
		return { stage: 'signin' as const, newHost, oldHost: url.host };
	}
	const code = await createHandoff(rt, s.user.id, state, s.factors);
	return {
		stage: 'handoff' as const,
		newHost,
		action: `${info.newUrl}/migrate/handoff`,
		code,
		state,
		name: s.user.name.split(' ')[0]
	};
};
