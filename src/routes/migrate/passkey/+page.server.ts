// New host: after the handoff, make a passkey for the new address.
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { migrationInfo, oldUrls, roleOf } from '#lib/server/migration/index.ts';

const ERRORS: Record<string, string> = {
	expired: 'That handoff expired or was already used.',
	state: 'That handoff was started in another browser or tab.',
	'wrong-host': 'That handoff was sent to the wrong address.'
};

export const load: PageServerLoad = async ({ locals, url }) => {
	const { rt } = locals;
	const info = migrationInfo(rt.config);
	if (info.phase === 'none' || !info.newUrl || !info.newRpId)
		error(404, 'Nothing is moving right now');
	if (roleOf(rt.config, url.origin) !== 'new')
		redirect(303, `${info.newUrl}/migrate/passkey`, { external: true });
	const newHost = new URL(info.newUrl).host;
	const restart = `${oldUrls(rt.config)[0] ?? info.newUrl}/migrate/start`;
	const e = url.searchParams.get('e');
	const s = locals.session;
	if (!s)
		return {
			stage: 'restart' as const,
			newHost,
			restart,
			error: e ? (ERRORS[e] ?? ERRORS.expired) : null
		};
	const keys = await rt.db
		.selectFrom('passkeys')
		.select(['name', 'created_at'])
		.where('user_id', '=', s.user.id)
		.where('rp_id', '=', info.newRpId)
		.orderBy('created_at', 'desc')
		.execute();
	return {
		stage: 'create' as const,
		newHost,
		name: s.user.name.split(' ')[0],
		keys,
		// Before cutover the old address is still where people sign in day to day.
		continueUrl: info.phase === 'prepare' ? rt.config.url : '/',
		continueHost: info.phase === 'prepare' ? new URL(rt.config.url).host : newHost,
		phase: info.phase
	};
};
