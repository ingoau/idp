import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { peopleList } from '#lib/server/services/admin-data.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:user-changed', 'live:membership-changed', 'live:security-changed');
	const people = await peopleList(event.locals.rt);
	return { people };
};
