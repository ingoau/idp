import type { LayoutServerLoad } from './$types';
import { paletteCss } from '#lib/server/branding.ts';

export const load: LayoutServerLoad = async ({ locals, cookies }) => {
	const c = locals.rt.config;
	const s = locals.session;
	return {
		/** The browser's time zone (set by the portal), so server-rendered "today" matches it. */
		tz: cookies.get('idp_tz') ?? null,
		brand: {
			name: c.branding.name,
			logo: c.branding.logo ?? null,
			css: paletteCss(c.branding.palette, {
				radius: c.branding.radius,
				spacing: c.branding.spacing,
				font: c.branding.font
			}),
			customCss: c.branding.css ?? null
		},
		me: s
			? {
					id: s.user.id,
					username: s.user.username,
					name: s.user.name,
					email: s.user.email,
					avatar: s.user.avatar ? `/avatar/${s.user.id}` : null,
					admin: locals.perms.admin
				}
			: null
	};
};
