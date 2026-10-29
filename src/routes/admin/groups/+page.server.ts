import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { groupSummaries } from '#lib/server/services/admin-data.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:membership-changed', 'live:requests-changed', 'live:config-changed');
	const { rt } = event.locals;
	const groups = await groupSummaries(rt);
	const file = rt.config.sources.get('groups')?.file ?? null;
	return { groups, file, writable: rt.config.writable };
};
