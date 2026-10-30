import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { emailDeliveries } from '#lib/server/services/email.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:email-changed');
	const { rt } = event.locals;
	const status = event.url.searchParams.get('status') ?? '';
	const { rows, counts } = await emailDeliveries(rt, status);
	return { status, counts, emails: rows, enabled: !!rt.config.smtp };
};
