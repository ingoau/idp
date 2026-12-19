// Setup links: an admin set someone up (or they asked for a password reset). Passkey first,
// password as the fallback when allowed. The link works once.
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import { findSetupLink, useSetupLink } from '#lib/server/services/accounts.ts';
import { appsFor, getUser, userGroups, groupsGranting } from '#lib/server/services/directory.ts';
import { checkPassword, setPassword } from '#lib/server/auth/factors.ts';
import { createSession, revokeAllSessions } from '#lib/server/auth/sessions.ts';
import { revokeAllGrants } from '#lib/server/oidc/backchannel.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { hasSecondFactor, setSetupCookie, soleFactor } from '#lib/server/web/setup.ts';
import { audit } from '#lib/server/services/audit.ts';
import { sha256, signToken, verifyToken } from '#lib/server/crypto.ts';
import { recoveryStatus, useRecoveryCode, verifyUserTotp } from '#lib/server/auth/factors.ts';
import { reserve, failReserved, succeed, formatWait } from '#lib/server/auth/ratelimit.ts';
import type { FactorUse } from '#lib/server/auth/levels.ts';

const SECOND_COOKIE = 'idp_reset2';

/**
 * A reset email never removes MFA: when the account has a TOTP, passkey or security key, a
 * reset link must first pass the existing second factor (or a recovery code). The result is
 * kept in a short-lived signed cookie bound to this link.
 */
function passedSecond(event: RequestEvent, linkId: string, userId: string): FactorUse | null {
	const t = event.cookies.get(SECOND_COOKIE);
	const c = t
		? verifyToken<{ l: string; u: string; m: 'totp' | 'recovery'; at: number }>(
				event.locals.rt.keys,
				'reset2',
				t
			)
		: null;
	return c && c.l === linkId && c.u === userId ? { m: c.m, at: c.at } : null;
}

/** What a reset still needs before it may set a password or passkey: null = nothing. */
async function secondNeeded(
	event: RequestEvent,
	link: { id: string; purpose: string },
	userId: string
): Promise<{ second: FactorUse | null; needed: boolean }> {
	if (link.purpose !== 'reset') return { second: null, needed: false };
	const second = passedSecond(event, link.id, userId);
	if (second) return { second, needed: false };
	return { second: null, needed: await hasSecondFactor(event.locals.rt, userId) };
}

async function rawLink(event: RequestEvent) {
	return event.locals.rt.db
		.selectFrom('setup_links')
		.selectAll()
		.where('token_hash', '=', sha256(event.params.token))
		.executeTakeFirst();
}

export const load: PageServerLoad = async (event) => {
	const { rt, session } = event.locals;
	const c = rt.config;
	const link = await findSetupLink(rt, event.params.token);
	if (!link) {
		// Just used it from this browser (e.g. reloaded after the passkey): carry on.
		const row = await rawLink(event);
		if (
			row?.used_at &&
			session?.user.id === row.user_id &&
			Date.now() - row.used_at < 3600e3 &&
			row.purpose !== 'reset'
		) {
			const creator = row.created_by ? await getUser(rt, row.created_by) : undefined;
			return {
				view: 'spare' as const,
				username: session.user.username,
				helper: creator?.name.split(' ')[0] ?? null
			};
		}
		return { view: 'expired' as const, signedIn: !!session };
	}
	const user = await getUser(rt, link.user_id);
	if (!user || user.disabled_at) return { view: 'expired' as const, signedIn: !!session };
	const creator = link.created_by ? await getUser(rt, link.created_by) : undefined;
	const groups = await userGroups(rt, user.id);
	// Bookmarks are only links, so they aren't something the invite gives access to.
	const apps = appsFor(c, groups).filter((a) => !a.hidden && a.kind !== 'bookmark');
	const via = [
		...new Set(apps.flatMap((a) => groupsGranting(c, a).filter((g) => groups.includes(g))))
	];
	const hasPasskey = !!(await rt.db
		.selectFrom('passkeys')
		.select('id')
		.where('user_id', '=', user.id)
		.executeTakeFirst());
	const { needed } = await secondNeeded(event, link, user.id);
	const confirm = needed
		? {
				totp: !!(await rt.db
					.selectFrom('totp')
					.select('user_id')
					.where('user_id', '=', user.id)
					.executeTakeFirst()),
				recovery: (await recoveryStatus(rt, user.id)).left > 0,
				passkey: hasPasskey
			}
		: null;
	return {
		confirm,
		view: link.purpose === 'reset' ? ('reset' as const) : ('setup' as const),
		purpose: link.purpose,
		user: {
			name: user.name,
			firstName: user.name.split(' ')[0],
			username: user.username,
			email: user.email
		},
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
	/** Reset only: the account's existing second factor (TOTP or a recovery code) first. */
	second: async (event) => {
		const { rt } = event.locals;
		const { link, user } = await validLink(event);
		if (link.purpose !== 'reset') return { ok: true };
		const code = String((await event.request.formData()).get('code') ?? '').trim();
		// Reserved before checking, so parallel guesses all count.
		const res = await reserve(rt, 'totp', user.id, event.locals.ip);
		if (!res.ok)
			return fail(429, {
				error: `Too many tries. Try again in ${formatWait(res.limit.waitMs)}.`,
				stage: 'second'
			});
		let m: 'totp' | 'recovery' | null = null;
		if (/^\d{6}$/.test(code.replace(/\s/g, '')))
			m = (await verifyUserTotp(rt, user.id, code.replace(/\s/g, ''))) ? 'totp' : null;
		else if (code && (await useRecoveryCode(rt, user.id, code))) m = 'recovery';
		if (!m) {
			const after = await failReserved(rt, 'totp', user.id, event.locals.ip);
			return fail(400, {
				error:
					after.waitMs > 0
						? `Too many tries. Try again in ${formatWait(after.waitMs)}.`
						: 'That code didn’t match. Try the newest one from your app.',
				stage: 'second'
			});
		}
		await succeed(rt, 'totp', user.id, event.locals.ip);
		if (m === 'recovery')
			await audit(rt, {
				action: 'factor.recovery_used',
				actor: { id: user.id, name: user.name, ip: event.locals.ip, via: 'portal' },
				target: { type: 'user', id: user.id, name: user.name }
			});
		event.cookies.set(
			SECOND_COOKIE,
			signToken(rt.keys, 'reset2', { l: link.id, u: user.id, m, at: Date.now() }, 30 * 60e3),
			{
				path: '/setup',
				httpOnly: true,
				sameSite: 'lax',
				secure: rt.config.url.startsWith('https://'),
				maxAge: 30 * 60
			}
		);
		return { ok: true };
	},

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
		const { second, needed } = await secondNeeded(event, link, user.id);
		if (needed)
			return fail(403, {
				error: 'Confirm it’s you with your authenticator app first.',
				stage: 'second'
			});
		setSetupCookie(rt, event, { userId: user.id, via: 'link', linkId: link.id, second: !!second });
		return { ok: true };
	},

	/** After the passkey: the link is used up and a session exists. Note how it started. */
	finish: async (event) => {
		const { rt, session } = event.locals;
		const row = await rawLink(event);
		if (
			!row?.used_at ||
			!session ||
			session.user.id !== row.user_id ||
			Date.now() - row.used_at > 10 * 60e3
		)
			return fail(400, { error: 'That link has been used' });
		// The passkey ceremony already made the session (with "link" only when that was safe)
		// and, for a reset, ended the other sessions and apps' tokens. This only records it.
		await audit(rt, {
			action: 'setup_link.used',
			actor: {
				id: row.user_id,
				name: session.user.name,
				ip: event.locals.ip,
				userAgent: event.locals.userAgent,
				via: 'portal'
			},
			target: { type: 'user', id: row.user_id, name: session.user.name },
			details: { purpose: row.purpose, factor: 'passkey' }
		});
		return { ok: true };
	},

	/** Password instead of a passkey (setup), or the new password (reset). */
	password: async (event) => {
		const { rt } = event.locals;
		const c = rt.config;
		const { link, user } = await validLink(event);
		if (c.auth.passkeysOnly)
			return fail(400, { error: 'Passwords are turned off here. Use a passkey.' });
		const { second, needed } = await secondNeeded(event, link, user.id);
		if (needed)
			return fail(403, {
				error: 'Confirm it’s you with your authenticator app first.',
				stage: 'second'
			});
		const fd = await event.request.formData();
		const pw = String(fd.get('password') ?? '');
		const again = String(fd.get('confirm') ?? '');
		const name = String(fd.get('name') ?? '').trim();
		if (pw !== again) return fail(400, { error: 'The two boxes don’t match', stage: 'password' });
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
		const actor = {
			id: user.id,
			name: user.name,
			ip: event.locals.ip,
			userAgent: event.locals.userAgent,
			via: 'portal' as const
		};
		if (link.purpose !== 'reset' && name && name !== user.name && name.length <= 80)
			await rt.db.updateTable('users').set({ name }).where('id', '=', user.id).execute();
		// Claimed first, atomically: of parallel requests with the same link only one gets on.
		if (!(await useSetupLink(rt, link.id))) redirect(303, event.url.pathname);
		await setPassword(rt, user.id, pw, actor);
		if (link.purpose === 'reset') {
			await revokeAllSessions(rt, user.id, 'password reset');
			// Apps holding refresh tokens are signed out too.
			await revokeAllGrants(rt, user.id);
		}
		const now = Date.now();
		// A reset that passed the second factor signs in with both. The link itself only counts
		// (for adding factors right away) when it isn't a reset and the new password is the
		// account's only way in.
		const vouch = link.purpose !== 'reset' && (await soleFactor(rt, user.id, 'password'));
		const factors: FactorUse[] = second
			? [{ m: 'password', at: now }, second]
			: [...(vouch ? [{ m: 'link' as const, at: now }] : []), { m: 'password', at: now }];
		const { token } = await createSession(rt, user.id, factors, {
			ip: event.locals.ip,
			userAgent: event.locals.userAgent,
			remember: true
		});
		setSessionCookie(rt, event.cookies, token, true);
		await audit(rt, {
			action: 'setup_link.used',
			actor,
			target: { type: 'user', id: user.id, name: user.name },
			details: { purpose: link.purpose, factor: 'password' }
		});
		event.cookies.delete(SECOND_COOKIE, { path: '/setup' });
		redirect(303, '/');
	}
};
