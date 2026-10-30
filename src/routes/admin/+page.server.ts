import type { PageServerLoad, Actions } from './$types';
import { commonActions } from '#lib/server/web/admin.ts';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { activity, needsYou, overviewStats, peopleList } from '#lib/server/services/admin-data.ts';
import { newerThan, updateInfo } from '#lib/server/services/updates.ts';
import { emailTrouble } from '#lib/server/services/email.ts';

export const load: PageServerLoad = async (event) => {
	// Every load guards itself: SvelteKit may skip re-running the layout load on __data.json.
	requireAdmin(event);
	event.depends(
		'live:activity',
		'live:requests-changed',
		'live:config-changed',
		'live:email-changed'
	);
	const { rt } = event.locals;
	const people = await peopleList(rt);
	const [needs, stats, recent, mailTrouble] = await Promise.all([
		needsYou(rt, people),
		overviewStats(rt, people, event.cookies.get('idp_tz')),
		activity(rt, { limit: 6 }),
		emailTrouble(rt)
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
			updateCheck: rt.config.ops.updateCheck,
			email: rt.config.smtp ? { trouble: mailTrouble } : null
		}
	};
};

export const actions: Actions = commonActions;
