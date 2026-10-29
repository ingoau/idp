import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { configPage } from '#lib/server/services/admin-config.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:config-changed');
	return configPage(event.locals.rt);
};
