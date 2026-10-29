import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import { createAppPassword } from '#lib/server/auth/factors.ts';
import { notifyNewFactor } from '#lib/server/auth/passkeys.ts';
import { inAllowed } from '#lib/server/services/directory.ts';
import { actorOf } from '#lib/server/web/guard.ts';
import { requireFactorChange, returnTo } from '../factor.server.ts';

function clientsFor(event: RequestEvent) {
	const { rt, groups } = event.locals;
	return [...rt.config.clients.values()]
		.filter(
			(cl) => cl.appPasswords && (!cl.allowedGroups.length || inAllowed(cl.allowedGroups, groups))
		)
		.map((cl) => ({
			key: cl.key,
			name: cl.name,
			ldap: cl.type === 'ldap',
			icon: cl.icon,
			iconUrl: cl.iconUrl
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export const load: PageServerLoad = async (event) => {
	await requireFactorChange(event);
	const clients = clientsFor(event);
	const want = event.url.searchParams.get('client');
	return {
		clients,
		selected: clients.find((c) => c.key === want)?.key ?? clients[0]?.key ?? null,
		returnTo: returnTo(event)
	};
};

export const actions: Actions = {
	default: async (event) => {
		const s = await requireFactorChange(event);
		const { rt } = event.locals;
		const fd = await event.request.formData();
		const client = clientsFor(event).find((c) => c.key === fd.get('client'));
		if (!client) return fail(400, { error: 'Pick an app' });
		const name =
			String(fd.get('name') ?? '')
				.trim()
				.slice(0, 60) || `${client.name} app password`;
		const { password } = await createAppPassword(rt, s.user.id, client.key, name, actorOf(event));
		await notifyNewFactor(rt, s.user.id, 'app_password', name);
		return {
			made: { password, client: client.name, ldap: client.ldap, name, username: s.user.username }
		};
	}
};
