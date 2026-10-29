// Redirect URI mismatch. Admins see the detail and the fix; same-site paths get a one-click
// "Allow" when config is writable. Everyone else gets "Something went wrong" and a code.
import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { sameSite } from '#lib/server/oidc/redirects.ts';
import {
	addRedirectUriEdit,
	checkWrites,
	commitWrites,
	redirectSnippet,
	ConfigWriteError
} from '#lib/server/config/writer.ts';
import { needsSudo, requireAdmin, actorOf } from '#lib/server/web/guard.ts';
import { audit } from '#lib/server/services/audit.ts';

async function lookup(event: RequestEvent) {
	const { rt } = event.locals;
	const ref = (event.url.searchParams.get('ref') ?? '').toUpperCase();
	if (!/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(ref)) return { ref: null };
	const block = await rt.db
		.selectFrom('redirect_blocks')
		.selectAll()
		.where('ref', '=', ref)
		.orderBy('last_at', 'desc')
		.executeTakeFirst();
	let key = block?.client_key;
	let uri = block?.uri;
	if (!block) {
		// The block's ref moves on with each repeat; older codes live in the audit log.
		const a = await rt.db
			.selectFrom('audit')
			.select(['client_key', 'details'])
			.where('ref', '=', ref)
			.where('action', '=', 'oidc.redirect_blocked')
			.executeTakeFirst();
		if (a) {
			key = a.client_key ?? undefined;
			uri = (JSON.parse(a.details ?? '{}') as { uri?: string }).uri;
		}
	}
	const cl = key ? rt.config.clients.get(key) : undefined;
	return { ref, cl, uri };
}

export const load: PageServerLoad = async (event) => {
	const { rt, perms } = event.locals;
	const { ref, cl, uri } = await lookup(event);
	const app = cl ? { name: cl.name, icon: cl.icon, iconUrl: cl.iconUrl } : null;
	if (!perms.admin || !cl || !uri)
		return {
			view: 'oops' as const,
			ref,
			app,
			activity: perms.admin && ref ? `/admin/activity?q=${ref}` : null
		};
	const same = sameSite(cl.url, uri);
	const src = cl.source;
	return {
		view: 'admin' as const,
		ref,
		app,
		key: cl.key,
		uri,
		allowed: cl.redirectUris,
		source: src ? `${src.file}${src.line ? `:${src.line}` : ''}` : null,
		sameSite: same,
		clientUrl: cl.url ?? null,
		writable: rt.config.writable,
		fixed: cl.redirectUris.includes(uri),
		cli: `idp client add-redirect ${cl.key} ${uri}`,
		snippet: redirectSnippet(cl.key, [...cl.redirectUris, uri]),
		activity: `/admin/activity?q=${ref}`
	};
};

export const actions: Actions = {
	allow: async (event) => {
		const { rt } = event.locals;
		requireAdmin(event);
		if (needsSudo(event)) return fail(403, { sudo: true });
		const { ref, cl, uri } = await lookup(event);
		if (!cl || !uri) return fail(404, { error: 'That request isn’t around any more' });
		if (!sameSite(cl.url, uri))
			return fail(400, { error: 'Only addresses on the app’s own site can be added from here' });
		if (!rt.config.writable)
			return fail(409, { error: 'Config is read-only. Run the command on the server instead.' });
		if (!cl.redirectUris.includes(uri)) {
			try {
				const w = addRedirectUriEdit(rt.config, cl.key, uri);
				checkWrites(rt.config, [w], { actorGroups: event.locals.groups });
				commitWrites([w]);
				const st = await rt.configs.reload([w.rel]);
				if (!st.ok) return fail(400, { error: 'The config didn’t reload. Check the Config page.' });
				await audit(rt, {
					action: 'client.redirect_added',
					actor: actorOf(event, 'admin-ui'),
					client: cl.key,
					ref,
					details: { uri, file: w.rel }
				});
			} catch (e) {
				if (e instanceof ConfigWriteError)
					return fail(400, { error: e.problems[0]?.message ?? e.message });
				throw e;
			}
		}
		await rt.db
			.updateTable('redirect_blocks')
			.set({ resolved_at: Date.now() })
			.where('client_key', '=', cl.key)
			.where('uri', '=', uri)
			.where('resolved_at', 'is', null)
			.execute();
		// We can't replay the app's original request (its state and nonce live in the app), so
		// send them back to the app to start sign-in again.
		redirect(303, cl.launchUrl ?? cl.url ?? '/');
	}
};
