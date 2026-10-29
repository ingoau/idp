import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const by = url.searchParams.get('by');
	const at = Number(url.searchParams.get('at') ?? 0);
	return { apps: Number(url.searchParams.get('apps') ?? 0), by, at };
};
