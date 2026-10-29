import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { activity } from '#lib/server/services/admin-data.ts';
import { filtersFrom, PERIODS, retentionText } from '#lib/server/services/admin-activity.ts';
import { redirectFix } from '#lib/server/services/admin-ops.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:activity');
	const { rt } = event.locals;
	const c = rt.config;
	const f = filtersFrom(event.url);
	const limit = Math.min(2000, Math.max(50, Number(event.url.searchParams.get('limit')) || 100));
	const lines = await activity(rt, { ...f, before: undefined, limit: limit + 1 });
	const more = lines.length > limit;
	const people = await rt.db
		.selectFrom('users')
		.select(['id', 'name', 'username'])
		.orderBy('name')
		.execute();
	return {
		filters: { q: f.q ?? '', person: f.person ?? '', app: f.app ?? '', period: f.period, limit },
		periods: Object.entries(PERIODS).map(([value, p]) => ({ value, label: p.label })),
		retention: retentionText(c.accounts.auditRetentionMs),
		people,
		apps: [...c.clients.values()].map((cl) => ({ key: cl.key, name: cl.name })),
		more,
		lines: lines.slice(0, limit).map((l) => {
			let fix = null;
			if (l.action === 'oidc.redirect_blocked' && l.client && typeof l.details.uri === 'string') {
				const cl = c.clients.get(l.client);
				fix = {
					...redirectFix(rt, l.client, l.details.uri),
					stillBlocked: !!cl && !cl.redirectUris.includes(l.details.uri),
					appName: cl?.name ?? l.client
				};
			}
			return { ...l, fix };
		})
	};
};
