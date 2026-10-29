import { removeMember } from '#lib/server/services/directory.ts';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import {
	attributeValues,
	canEditAttribute,
	DirectoryError,
	formatAttr,
	setAttribute,
	userGroups
} from '#lib/server/services/directory.ts';
import { deleteUser } from '#lib/server/services/accounts.ts';
import { emailEnabled, sendMail } from '#lib/server/services/email.ts';
import { audit } from '#lib/server/services/audit.ts';
import { createEmailCode, lastEmailCodeAt, verifyEmailCode } from '#lib/server/auth/factors.ts';
import { enrolled } from '#lib/server/auth/enrolment.ts';
import { requirementMet } from '#lib/server/auth/levels.ts';
import { sessionCookieName } from '#lib/server/auth/sessions.ts';
import { actorOf, requireUser } from '#lib/server/web/guard.ts';
import type { Runtime } from '#lib/server/runtime.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const AVATAR_MAX = 200_000;

async function pendingEmail(rt: Runtime, userId: string) {
	const r = await rt.db
		.selectFrom('email_codes')
		.select(['email', 'created_at'])
		.where('user_id', '=', userId)
		.where('purpose', '=', 'verify')
		.where('used_at', 'is', null)
		.where('expires_at', '>', Date.now())
		.orderBy('created_at', 'desc')
		.executeTakeFirst();
	return r ?? null;
}

/** How many separate ways this person has to sign in. */
async function signInWays(rt: Runtime, userId: string) {
	const e = await enrolled(rt, userId);
	return (
		e.passkeysUv +
		e.securityKeys +
		(e.password ? 1 : 0) +
		(e.email ? 1 : 0) +
		e.upstreamTrust.length
	);
}

function freshStrong(event: RequestEvent) {
	const c = event.locals.rt.config;
	return requirementMet(c, event.locals.session!.factors, {
		level: 'strong',
		maxAge: c.admin.sudoWindowMs
	});
}

async function sendCode(rt: Runtime, user: { id: string; name: string }, email: string) {
	const last = await lastEmailCodeAt(rt, user.id, 'verify');
	if (last && Date.now() - last < 30e3) return 'Wait a few seconds before asking for another code';
	const code = await createEmailCode(rt, user.id, email, 'verify');
	try {
		await sendMail(rt, email, 'verify-email', { user: user.name.split(' ')[0], code });
	} catch (e) {
		rt.log.warn({ err: e }, 'verify email failed');
		return 'We couldn’t send the email. Try again in a bit.';
	}
	return null;
}

export const load: PageServerLoad = async (event) => {
	const s = requireUser(event);
	const { rt, perms } = event.locals;
	event.depends('live:user-changed', 'live:security-changed', 'live:config-changed');
	const c = rt.config;
	const [values, links, pending, synced] = await Promise.all([
		attributeValues(rt, s.user.id),
		rt.db.selectFrom('upstream_links').selectAll().where('user_id', '=', s.user.id).execute(),
		pendingEmail(rt, s.user.id),
		rt.db
			.selectFrom('memberships')
			.select(['group_key', 'upstream'])
			.where('user_id', '=', s.user.id)
			.where('source', '=', 'upstream')
			.execute()
	]);
	const groups = event.locals.groups;
	const editable = [...c.attributes.values()]
		.filter((a) => canEditAttribute(c, perms, a.key, groups, true) && a.user_editable)
		.map((a) => ({
			key: a.key,
			label: a.label ?? a.key,
			type: a.type,
			values: a.values ?? [],
			value: values[a.key]
		}));
	const setByAdmins = [...c.attributes.values()]
		.filter((a) => !a.user_editable && values[a.key] !== null && values[a.key] !== undefined)
		.map((a) => ({
			key: a.key,
			label: a.label ?? a.key,
			value: formatAttr(c, a.key, values[a.key])
		}));
	const upstreams = [...c.upstreams.values()].map((u) => {
		const l = links.find((x) => x.upstream === u.key);
		return {
			key: u.key,
			name: u.displayName,
			type: u.type,
			linked: l ? { login: l.login ?? l.email ?? null, at: l.linked_at } : null,
			syncs: synced.filter((m) => m.upstream === u.key).map((m) => m.group_key)
		};
	});
	return {
		profile: {
			name: s.user.name,
			username: s.user.username,
			email: s.user.email,
			emailVerified: !!s.user.email_verified,
			avatar: s.user.avatar ? `/avatar/${s.user.id}?v=${s.user.avatar.length}` : null
		},
		emailEditable: c.accounts.emailEditable,
		smtp: emailEnabled(rt),
		pendingEmail: pending?.email ?? null,
		editable,
		setByAdmins,
		upstreams,
		selfDelete: c.accounts.selfDelete ? { fresh: freshStrong(event) } : null
	};
};

export const actions: Actions = {
	save: async (event) => {
		const s = requireUser(event);
		const { rt, perms } = event.locals;
		const c = rt.config;
		const fd = await event.request.formData();
		const actor = actorOf(event);
		const name = String(fd.get('name') ?? '')
			.trim()
			.replace(/\s+/g, ' ');
		if (!name) return fail(400, { field: 'name', error: 'Your name can’t be empty' });
		if (name.length > 80)
			return fail(400, {
				field: 'name',
				error: 'That name is a bit long. Keep it under 80 characters.'
			});

		// Attributes first, so a bad value doesn't half-save the form.
		const groups = await userGroups(rt, s.user.id);
		const current = await attributeValues(rt, s.user.id);
		const changes: [string, unknown][] = [];
		for (const a of c.attributes.values()) {
			if (!a.user_editable || !canEditAttribute(c, perms, a.key, groups, true)) continue;
			const raw = a.type === 'bool' ? fd.get(`attr.${a.key}`) === 'on' : fd.get(`attr.${a.key}`);
			if (raw === null && a.type !== 'bool') continue;
			const next = a.type === 'bool' ? raw : String(raw).trim();
			const before = current[a.key];
			const same =
				a.type === 'list'
					? (Array.isArray(before) ? before.join(', ') : '') === next
					: String(before ?? '') === String(next) || (before === null && next === '');
			if (!same) changes.push([a.key, next]);
		}
		try {
			for (const [k, v] of changes) await setAttribute(rt, s.user.id, k, v, actor);
		} catch (e) {
			if (e instanceof DirectoryError) return fail(400, { error: e.message });
			throw e;
		}

		if (name !== s.user.name) {
			await rt.db.updateTable('users').set({ name }).where('id', '=', s.user.id).execute();
			await audit(rt, {
				action: 'user.renamed_display',
				actor,
				target: { type: 'user', id: s.user.id, name },
				details: { from: s.user.name }
			});
		}

		let emailPending: string | null = null;
		let emailSaved = false;
		if (c.accounts.emailEditable && fd.has('email')) {
			const email = String(fd.get('email') ?? '').trim();
			if (email.toLowerCase() !== (s.user.email ?? '').toLowerCase()) {
				if (email && !EMAIL_RE.test(email))
					return fail(400, { field: 'email', error: 'That doesn’t look like an email address' });
				if (email) {
					const taken = await rt.db
						.selectFrom('users')
						.select('id')
						.where('email', '=', email)
						.where('id', '!=', s.user.id)
						.executeTakeFirst();
					if (taken)
						return fail(400, { field: 'email', error: 'Another account already uses that email' });
				}
				if (email && emailEnabled(rt)) {
					const err = await sendCode(rt, s.user, email);
					if (err) return fail(429, { field: 'email', error: err });
					emailPending = email;
				} else {
					// Without email sending there's no way to confirm it, so it's saved unverified.
					await rt.db
						.updateTable('users')
						.set({ email: email || null, email_verified: 0 })
						.where('id', '=', s.user.id)
						.execute();
					await audit(rt, {
						action: 'user.email_changed',
						actor,
						target: { type: 'user', id: s.user.id, name },
						details: { verified: false }
					});
					emailSaved = true;
				}
			}
		}
		rt.bus.publish({ type: 'user-changed', userId: s.user.id });
		return { saved: true, emailPending, emailSaved };
	},

	sendCode: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		if (!emailEnabled(rt)) return fail(400, { error: 'Email isn’t set up here' });
		const pending = await pendingEmail(rt, s.user.id);
		const email = pending?.email ?? s.user.email;
		if (!email) return fail(400, { error: 'Add an email address first' });
		const err = await sendCode(rt, s.user, email);
		if (err) return fail(429, { error: err });
		return { emailPending: email };
	},

	verify: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const code = String((await event.request.formData()).get('code') ?? '');
		const r = await verifyEmailCode(rt, s.user.id, 'verify', code);
		if (!r.ok || !r.email)
			return fail(400, {
				codeError: r.left
					? `That code didn’t match. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left.`
					: 'That code has expired. Ask for a new one.'
			});
		const taken = await rt.db
			.selectFrom('users')
			.select('id')
			.where('email', '=', r.email)
			.where('id', '!=', s.user.id)
			.executeTakeFirst();
		if (taken) return fail(400, { codeError: 'Another account already uses that email' });
		await rt.db
			.updateTable('users')
			.set({ email: r.email, email_verified: 1 })
			.where('id', '=', s.user.id)
			.execute();
		await audit(rt, {
			action: 'user.email_changed',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name },
			details: { verified: true }
		});
		rt.bus.publish({ type: 'user-changed', userId: s.user.id });
		return { verified: r.email };
	},

	cancelEmail: async (event) => {
		const s = requireUser(event);
		await event.locals.rt.db
			.updateTable('email_codes')
			.set({ used_at: Date.now() })
			.where('user_id', '=', s.user.id)
			.where('purpose', '=', 'verify')
			.where('used_at', 'is', null)
			.execute();
		return { cancelled: true };
	},

	avatar: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const raw = String((await event.request.formData()).get('avatar') ?? '');
		if (raw && (raw.length > AVATAR_MAX || !AVATAR_RE.test(raw)))
			return fail(400, { error: 'That photo didn’t work. Try a JPEG or PNG.' });
		await rt.db
			.updateTable('users')
			.set({ avatar: raw || null })
			.where('id', '=', s.user.id)
			.execute();
		await audit(rt, {
			action: raw ? 'user.avatar_changed' : 'user.avatar_removed',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name }
		});
		rt.bus.publish({ type: 'user-changed', userId: s.user.id });
		return { avatar: true };
	},

	unlink: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const upstream = String((await event.request.formData()).get('upstream') ?? '');
		const link = await rt.db
			.selectFrom('upstream_links')
			.select('subject')
			.where('user_id', '=', s.user.id)
			.where('upstream', '=', upstream)
			.executeTakeFirst();
		if (!link) return fail(404, { error: 'That account isn’t linked' });
		if ((await signInWays(rt, s.user.id)) <= 1)
			return fail(400, {
				error: 'This is your only way to sign in. Add a passkey first, then unlink it.'
			});
		await rt.db
			.deleteFrom('upstream_links')
			.where('user_id', '=', s.user.id)
			.where('upstream', '=', upstream)
			.execute();
		// Memberships that upstream synced go with the link; manual ones stay.
		const synced = await rt.db
			.selectFrom('memberships')
			.select('group_key')
			.where('user_id', '=', s.user.id)
			.where('source', '=', 'upstream')
			.where('upstream', '=', upstream)
			.execute();
		for (const m of synced)
			await removeMember(rt, s.user.id, m.group_key, { actor: actorOf(event), force: true }).catch(
				() => {}
			);
		await audit(rt, {
			action: 'upstream.unlinked',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name },
			details: { upstream }
		});
		rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return { unlinked: upstream };
	},

	delete: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		if (!rt.config.accounts.selfDelete)
			return fail(403, { deleteError: 'Ask an admin to delete your account' });
		if (!freshStrong(event))
			redirect(303, `/signin?return_to=${encodeURIComponent('/profile#delete')}&level=strong`);
		const confirm = String((await event.request.formData()).get('confirm') ?? '')
			.trim()
			.replace(/^@/, '');
		if (confirm !== s.user.username)
			return fail(400, { deleteError: `Type ${s.user.username} to confirm` });
		try {
			await deleteUser(rt, s.user.id, actorOf(event));
		} catch (e) {
			if (e instanceof DirectoryError) return fail(409, { deleteError: e.message });
			throw e;
		}
		event.cookies.delete(sessionCookieName(rt), { path: '/' });
		redirect(303, '/signed-out');
	}
};
