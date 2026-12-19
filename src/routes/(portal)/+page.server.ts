import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { appsFor } from '#lib/server/services/directory.ts';
import { enrolled } from '#lib/server/auth/enrolment.ts';
import { capability, levelOptions } from '#lib/server/auth/levels.ts';
import { levelIndex } from '#lib/server/config/resolve.ts';
import { requestableFor } from '#lib/server/services/requests.ts';
import { requireUser } from '#lib/server/web/guard.ts';
import { greetingFor } from '#lib/greeting.ts';

export const load: PageServerLoad = async (event) => {
	const s = requireUser(event);
	const { rt, groups } = event.locals;
	event.depends('live:apps-changed', 'live:membership-changed', 'live:user-changed');
	const c = rt.config;
	const cap = capability(await enrolled(rt, s.user.id), levelOptions(c));
	const pins = await rt.db
		.selectFrom('pins')
		.select(['item', 'position'])
		.where('user_id', '=', s.user.id)
		.orderBy('position')
		.execute();
	const apps = appsFor(c, groups)
		.filter((a) => !a.hidden)
		.map((a) => ({
			key: a.key,
			name: a.name,
			icon: a.icon,
			iconUrl: a.iconUrl,
			url: a.kind === 'oidc' ? `/launch/${a.key}` : a.url!,
			category:
				a.category && (!c.portal.categories.length || c.portal.categories.includes(a.category))
					? a.category
					: 'Other',
			level: a.level,
			// A bookmark is just a link, so it never waits on setting up a sign-in method.
			locked: a.kind !== 'bookmark' && (!cap || levelIndex(cap) < levelIndex(a.level))
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	const order = [...c.portal.categories, 'Other'];
	const categories = order
		.map((name) => ({ name, apps: apps.filter((a) => a.category === name) }))
		.filter((x) => x.apps.length);
	const pinned = pins.map((p) => apps.find((a) => a.key === p.item)).filter(Boolean) as typeof apps;
	const tz = event.cookies.get('idp_tz');
	return {
		pinned,
		categories,
		greeting: greetingFor(s.user.name, tz ?? null),
		canRequest: requestableFor(rt, groups).length > 0
	};
};

export const actions: Actions = {
	pin: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const item = String((await event.request.formData()).get('item') ?? '');
		const existing = await rt.db
			.selectFrom('pins')
			.select('item')
			.where('user_id', '=', s.user.id)
			.execute();
		if (existing.some((p) => p.item === item)) {
			await rt.db
				.deleteFrom('pins')
				.where('user_id', '=', s.user.id)
				.where('item', '=', item)
				.execute();
			return { pinned: false };
		}
		if (existing.length >= 12) return fail(400, { error: 'You can pin up to 12 apps' });
		await rt.db
			.insertInto('pins')
			.values({ user_id: s.user.id, item, position: existing.length })
			.execute();
		return { pinned: true };
	}
};
