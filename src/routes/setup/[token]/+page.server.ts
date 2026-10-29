// Setup links: an admin set someone up (or they asked for a password reset). Passkey first,
// password as the fallback when allowed. The link works once.
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import { findSetupLink, useSetupLink } from '#lib/server/services/accounts.ts';
import { appsFor, getUser, userGroups, groupsGranting } from '#lib/server/services/directory.ts';
import { checkPassword, setPassword } from '#lib/server/auth/factors.ts';
import { addFactors, createSession, revokeAllSessions } from '#lib/server/auth/sessions.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { setSetupCookie } from '#lib/server/web/setup.ts';
import { audit } from '#lib/server/services/audit.ts';
import { sha256 } from '#lib/server/crypto.ts';

async function rawLink(event: RequestEvent) {
	return event.locals.rt.db.selectFrom('setup_links').selectAll().where('token_hash', '=', sha256(event.params.token)).executeTakeFirst();
}

export const load: PageServerLoad = async (event) => {
	const { rt, session } = event.locals;
	const c = rt.config;
	const link = await findSetupLink(rt, event.params.token);
	if (!link) {
		// Just used it from this browser (e.g. reloaded after the passkey): carry on.
		const row = await rawLink(event);
		if (row?.used_at && session?.user.id === row.user_id && Date.now() - row.used_at < 3600e3 && row.purpose !== 'reset') {
			const creator = row.created_by ? await getUser(rt, row.created_by) : undefined;
			return { view: 'spare' as const, username: session.user.username, helper: creator?.name.split(' ')[0] ?? null };
		}
		return { view: 'expired' as const, signedIn: !!session };
	}
	const user = await getUser(rt, link.user_id);
	if (!user || user.disabled_at) return { view: 'expired' as const, signedIn: !!session };
	const creator = link.created_by ? await getUser(rt, link.created_by) : undefined;
	const groups = await userGroups(rt, user.id);
	const apps = appsFor(c, groups).filter((a) => !a.hidden);
	const via = [...new Set(apps.flatMap((a) => groupsGranting(c, a).filter((g) => groups.includes(g))))];
	const hasPasskey = !!(await rt.db.selectFrom('passkeys').select('id').where('user_id', '=', user.id).executeTakeFirst());
	return {
		view: link.purpose === 'reset' ? ('reset' as const) : ('setup' as const),
		purpose: link.purpose,
		user: { name: user.name, firstName: user.name.split(' ')[0], username: user.username, email: user.email },
		inviter: creator ? creator.name.split(' ')[0] : null,
		expiresIn: link.expires_at - Date.now(),
		apps: apps.map((a) => a.name),
		via,
		passwordAllowed: !c.auth.passkeysOnly,
		hasPasskey,
		password: { minLength: c.auth.password.minLength, checkBreached: c.auth.password.checkBreached }
	};
};

async function validLink(event: RequestEvent) {
	const link = await findSetupLink(event.locals.rt, event.params.token);
	if (!link) redirect(303, event.url.pathname);
	const user = await getUser(event.locals.rt, link.user_id);
	if (!user || user.disabled_at) redirect(303, event.url.pathname);
	return { link, user };
}

export const actions: Actions = {
	/** Before the passkey ceremony: save the name and let this browser register for the account. */
	start: async (event) => {
		const { rt } = event.locals;
		const { link, user } = await validLink(event);
		const fd = await event.request.formData();
		const name = String(fd.get('name') ?? '').trim();
		if (link.purpose !== 'reset' && name && name !== user.name) {
			if (name.length > 80) return fail(400, { error: 'That name is a bit long' });
			await rt.db.updateTable('users').set({ name }).where('id', '=', user.id).execute();
		}
		setSetupCookie(rt, event, { userId: user.id, linkId: link.id });
		return { ok: true };
	},

	/** After the passkey: the link is used up and a session exists. Note how it started. */
	finish: async (event) => {
		const { rt, session } = event.locals;
		const row = await rawLink(event);
		if (!row?.used_at || !session || session.user.id !== row.user_id || Date.now() - row.used_at > 10 * 60e3) return fail(400, { error: 'That link has been used' });
		await addFactors(rt, session.session.id, [{ m: 'link', at: Date.now() }]);
		if (row.purpose === 'reset') await revokeAllSessions(rt, row.user_id, 'reset with a setup link', { except: session.session.id });
		await audit(rt, { action: 'setup_link.used', actor: { id: row.user_id, name: session.user.name, ip: event.locals.ip, userAgent: event.locals.userAgent, via: 'portal' }, target: { type: 'user', id: row.user_id, name: session.user.name }, details: { purpose: row.purpose, factor: 'passkey' } });
		return { ok: true };
	},

	/** Password instead of a passkey (setup), or the new password (reset). */
	password: async (event) => {
		const { rt } = event.locals;
		const c = rt.config;
		const { link, user } = await validLink(event);
		if (c.auth.passkeysOnly) return fail(400, { error: 'Passwords are turned off here. Use a passkey.' });
		const fd = await event.request.formData();
		const pw = String(fd.get('password') ?? '');
		const again = String(fd.get('confirm') ?? '');
		const name = String(fd.get('name') ?? '').trim();
		if (pw !== again) return fail(400, { error: 'The two boxes don’t match', stage: 'password' });
		const chk = await checkPassword(rt, pw);
		if (!chk.long) return fail(400, { error: `Use at least ${c.auth.password.minLength} characters`, stage: 'password' });
		if (!chk.short) return fail(400, { error: `Keep it under ${c.auth.password.maxLength} characters`, stage: 'password' });
		if (chk.breached) return fail(400, { error: 'That one is in a known data breach. Pick another.', breached: true, stage: 'password' });
		const actor = { id: user.id, name: user.name, ip: event.locals.ip, userAgent: event.locals.userAgent, via: 'portal' as const };
		if (link.purpose !== 'reset' && name && name !== user.name && name.length <= 80) await rt.db.updateTable('users').set({ name }).where('id', '=', user.id).execute();
		await setPassword(rt, user.id, pw, actor);
		await useSetupLink(rt, link.id);
		if (link.purpose === 'reset') await revokeAllSessions(rt, user.id, 'password reset');
		const now = Date.now();
		const { token } = await createSession(rt, user.id, [{ m: 'link', at: now }, { m: 'password', at: now }], { ip: event.locals.ip, userAgent: event.locals.userAgent, remember: true });
		setSessionCookie(rt, event.cookies, token, true);
		await audit(rt, { action: 'setup_link.used', actor, target: { type: 'user', id: user.id, name: user.name }, details: { purpose: link.purpose, factor: 'password' } });
		redirect(303, '/');
	}
};
