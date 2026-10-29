// Forward auth sends people here when their account can't open an app.
import type { PageServerLoad } from './$types';
import { allApps } from '#lib/server/services/directory.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	const key = url.searchParams.get('app') ?? '';
	const app = allApps(locals.rt.config).find(
		(a) => a.key === key || (key && a.key === `fa:${key}`)
	);
	return { app: app ? { name: app.name, icon: app.icon, iconUrl: app.iconUrl } : null };
};
