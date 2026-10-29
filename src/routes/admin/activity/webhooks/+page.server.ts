import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { webhookDeliveries } from '#lib/server/services/admin-activity.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:activity');
	const { rt } = event.locals;
	const status = event.url.searchParams.get('status') ?? '';
	const { rows, counts } = await webhookDeliveries(rt, status);
	return {
		status,
		counts,
		deliveries: rows,
		webhooks: [...rt.config.webhooks.values()].map((w) => ({
			key: w.key,
			url: w.url,
			events: w.events ?? [],
			source: rt.config.sources.get(`webhooks.${w.key}`) ?? null
		}))
	};
};
