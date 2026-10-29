import type { PageServerLoad, Actions } from './$types';
import { commonActions } from '#lib/server/web/admin.ts';
import { activity, needsYou, overviewStats, peopleList } from '#lib/server/services/admin-data.ts';
import { newerThan, updateInfo } from '#lib/server/services/updates.ts';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('live:activity', 'live:requests-changed', 'live:config-changed');
	const { rt } = locals;
	const people = await peopleList(rt);
	const [needs, stats, recent] = await Promise.all([
		needsYou(rt, people),
		overviewStats(rt, people),
		activity(rt, { limit: 6 })
	]);
	const latest = rt.configs.latest;
	const up = updateInfo(rt);
	return {
		stats,
		needs,
		recent,
		system: {
			ok: latest?.ok !== false,
			files: rt.configs.raw?.files.length ?? 0,
			at: latest?.at ?? rt.startedAt,
			changed: latest?.files.slice(0, 2) ?? [],
			problems:
				latest?.ok === false ? latest.problems.filter((p) => p.severity === 'error').length : 0,
			version: rt.version,
			latest: up.latest,
			newer: !!(up.latest && newerThan(up.latest, rt.version)),
			checkedAt: up.checkedAt,
			releaseUrl: up.url,
			updateCheck: rt.config.ops.updateCheck
		}
	};
};

export const actions: Actions = commonActions;
