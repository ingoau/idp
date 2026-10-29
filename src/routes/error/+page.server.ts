// Friendly OIDC errors: non-admins get a reference code; admins also get a link to Activity.
import type { PageServerLoad } from './$types';
import { clientByOidcId } from '#lib/server/oidc/provider.ts';

export const load: PageServerLoad = async ({ locals, url }) => {
	const ref = url.searchParams.get('ref');
	const cl = url.searchParams.get('client')
		? clientByOidcId(locals.rt.config, url.searchParams.get('client')!)
		: undefined;
	const validRef = ref && /^[0-9A-F]{4}-[0-9A-F]{4}$/i.test(ref) ? ref.toUpperCase() : null;
	return {
		ref: validRef,
		app: cl ? { name: cl.name, icon: cl.icon, iconUrl: cl.iconUrl } : null,
		activity: locals.perms.admin && validRef ? `/admin/activity?q=${validRef}` : null
	};
};
