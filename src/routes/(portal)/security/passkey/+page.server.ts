import type { PageServerLoad } from './$types';
import { providerName } from '#lib/server/auth/passkeys.ts';
import { requireFactorChange, returnTo } from '../factor.server.ts';

export const load: PageServerLoad = async (event) => {
	const s = await requireFactorChange(event);
	event.depends('live:security-changed');
	const keys = await event.locals.rt.db
		.selectFrom('passkeys')
		.select(['id', 'aaguid'])
		.where('user_id', '=', s.user.id)
		.execute();
	return {
		uv:
			event.url.searchParams.get('uv') === 'required'
				? ('required' as const)
				: ('preferred' as const),
		returnTo: returnTo(event),
		count: keys.length,
		providers: Object.fromEntries(keys.map((k) => [k.id, providerName(k.aaguid)]))
	};
};
