// Invite links: pick a username, then passkey first (password if allowed).
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import { findInvite, redeemInvite, updateUnclaimedUser } from '#lib/server/services/accounts.ts';
import {
	appsFor,
	getUser,
	groupsGranting,
	DirectoryError
} from '#lib/server/services/directory.ts';
import { checkPassword, setPassword } from '#lib/server/auth/factors.ts';
import { createSession } from '#lib/server/auth/sessions.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { setSetupCookie, setupClaim, soleFactor } from '#lib/server/web/setup.ts';
import { audit } from '#lib/server/services/audit.ts';

export const load: PageServerLoad = async (event) => {
	const { rt, session } = event.locals;
	const c = rt.config;
	const inv = await findInvite(rt, event.params.token);
	if (!inv) return { view: 'expired' as const, signedIn: !!session };
	const groups = (JSON.parse(inv.groups) as string[]).filter((g) => c.groups.has(g));
	// Bookmarks are only links, so they aren't something the invite gives access to.
	const apps = appsFor(c, groups).filter((a) => !a.hidden && a.kind !== 'bookmark');
	const via = [
		...new Set(apps.flatMap((a) => groupsGranting(c, a).filter((g) => groups.includes(g))))
	];
	const creator = inv.created_by ? await getUser(rt, inv.created_by) : undefined;
	// Came back after making the account but before the passkey: prefill it.
	const claim = setupClaim(rt, event);
	const pending = claim?.via === 'invite' ? await getUser(rt, claim.userId) : undefined;
	return {
		view: 'join' as const,
		inviter: creator?.name.split(' ')[0] ?? null,
		expiresIn: inv.expires_at - Date.now(),
		apps: apps.map((a) => a.name),
		via,
		passwordAllowed: !c.auth.passkeysOnly,
		password: {
			minLength: c.auth.password.minLength,
			checkBreached: c.auth.password.checkBreached
		},
		pending:
			pending && !pending.password_hash
				? { username: pending.username, name: pending.name, email: pending.email }
				: null,
		signedInAs: session?.user.username ?? null
	};
};

function fields(fd: FormData) {
	return {
		username: String(fd.get('username') ?? '')
			.trim()
			.toLowerCase(),
		name: String(fd.get('name') ?? '').trim(),
		email: String(fd.get('email') ?? '').trim() || null
	};
}

/** Create the account (or fix the one this browser just made but never finished). */
async function account(event: RequestEvent, input: ReturnType<typeof fields>): Promise<string> {
	const { rt } = event.locals;
	const claim = setupClaim(rt, event);
	if (claim?.via === 'invite' && (await updateUnclaimedUser(rt, claim.userId, input)))
		return claim.userId;
	return redeemInvite(rt, event.params.token, input);
}

function problem(e: unknown) {
	if (e instanceof DirectoryError)
		return fail(400, {
			error: e.message,
			field: /email/i.test(e.message)
				? 'email'
				: /expired|used up/i.test(e.message)
					? null
					: 'username'
		});
	throw e;
}

export const actions: Actions = {
	create: async (event) => {
		const { rt } = event.locals;
		const input = fields(await event.request.formData());
		if (!input.name) return fail(400, { error: 'Add your name', field: 'name' });
		try {
			const id = await account(event, input);
			setSetupCookie(rt, event, { userId: id, via: 'invite' });
			return { ok: true };
		} catch (e) {
			return problem(e);
		}
	},

	/**
	 * After the passkey. Nothing to grant here any more: the passkey ceremony made the session
	 * (and decided whether it vouches for the new account) and recorded the redemption. This
	 * only confirms the page may carry on.
	 */
	finish: async (event) => {
		if (!event.locals.session) return fail(400, {});
		return { ok: true };
	},

	password: async (event) => {
		const { rt } = event.locals;
		const c = rt.config;
		if (c.auth.passkeysOnly)
			return fail(400, {
				error: 'Passwords are turned off here. Use a passkey.',
				stage: 'password'
			});
		const fd = await event.request.formData();
		const input = fields(fd);
		const pw = String(fd.get('password') ?? '');
		if (!input.name) return fail(400, { error: 'Add your name', field: 'name', stage: 'password' });
		if (pw !== String(fd.get('confirm') ?? ''))
			return fail(400, { error: 'The two boxes don’t match', stage: 'password' });
		const chk = await checkPassword(rt, pw);
		if (!chk.long)
			return fail(400, {
				error: `Use at least ${c.auth.password.minLength} characters`,
				stage: 'password'
			});
		if (!chk.short)
			return fail(400, {
				error: `Keep it under ${c.auth.password.maxLength} characters`,
				stage: 'password'
			});
		if (chk.breached)
			return fail(400, {
				error: 'That one is in a known data breach. Pick another.',
				breached: true,
				stage: 'password'
			});
		let id: string;
		try {
			id = await account(event, input);
		} catch (e) {
			const f = problem(e);
			return fail(400, { ...f.data, stage: 'password' });
		}
		const actor = {
			id,
			name: input.name,
			ip: event.locals.ip,
			userAgent: event.locals.userAgent,
			via: 'portal' as const
		};
		await setPassword(rt, id, pw, actor);
		const now = Date.now();
		// The invite vouches for the new account ("link": add a backup right away) only while
		// the password is its only way in.
		const vouch = await soleFactor(rt, id, 'password');
		const { token } = await createSession(
			rt,
			id,
			[...(vouch ? [{ m: 'link' as const, at: now }] : []), { m: 'password', at: now }],
			{ ip: event.locals.ip, userAgent: event.locals.userAgent, remember: true }
		);
		setSessionCookie(rt, event.cookies, token, true);
		event.cookies.delete('idp_setup', { path: '/' });
		await audit(rt, {
			action: 'invite.redeemed',
			actor,
			target: { type: 'user', id, name: input.name },
			details: { factor: 'password' }
		});
		redirect(303, '/');
	}
};
