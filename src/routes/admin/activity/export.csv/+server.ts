import type { RequestHandler } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { activity } from '#lib/server/services/admin-data.ts';
import { activityCsv, filtersFrom } from '#lib/server/services/admin-activity.ts';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const f = filtersFrom(event.url);
	const lines = await activity(event.locals.rt, { ...f, before: undefined, limit: 10_000 });
	const day = new Date().toISOString().slice(0, 10);
	return new Response(activityCsv(lines), {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="idp-activity-${day}.csv"`,
			'cache-control': 'no-store'
		}
	});
};
