import type { PageServerLoad } from './$types';
import { requireAdmin } from '#lib/server/web/guard.ts';
import { allApps } from '#lib/server/services/directory.ts';
import { appSummary, changedInLatest } from '#lib/server/services/admin-data.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:config-changed', 'live:activity');
	const { rt } = event.locals;
	const c = rt.config;
	const changed = changedInLatest(rt);
	const blocks = await rt.db
		.selectFrom('redirect_blocks')
		.select(['client_key', 'uri', 'count'])
		.where('resolved_at', 'is', null)
		.execute();
	const ldapFor = new Set(
		[...c.clients.values()].filter((x) => x.type === 'ldap').map((x) => x.key)
	);
	const apps = allApps(c).map((a) => {
		const blocked = blocks
			.filter((b) => b.client_key === a.key && !a.client?.redirectUris.includes(b.uri))
			.reduce((n, b) => n + b.count, 0);
		return { ...appSummary(a), blocked, changed: changed.has(a.key) };
	});
	const files = new Set(apps.map((a) => a.source?.file).filter(Boolean));
	return {
		apps,
		files: [...files] as string[],
		hasLdap: ldapFor.size > 0,
		firstFile: c.sources.get('clients')?.file ?? null
	};
};
