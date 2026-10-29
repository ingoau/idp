// Who may register a passkey right now: a signed-in user (with the right session), someone
// holding a setup link, or the first admin in the setup wizard.
import type { RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import { safeEqual, signToken, verifyToken } from '../crypto.ts';
import { capability, currentLevel, levelOptions } from '../auth/levels.ts';
import { enrolled } from '../auth/enrolment.ts';
import { adminUsers, getUser } from '../services/directory.ts';
import { bootstrapRecord } from './wizard.ts';

export const SETUP_COOKIE = 'idp_setup';

/**
 * Who this browser may register a passkey for, and why. Every claim names its origin and is
 * checked against it again on use: a live setup link, the account this browser just made from
 * an invite (still without any way to sign in), or the first admin in the wizard (while the
 * bootstrap token it started with is live).
 */
export type SetupClaim =
	| {
			userId: string;
			via: 'link';
			linkId: string;
			/** reset links: passed the existing second factor */ second?: boolean;
	  }
	| { userId: string; via: 'invite' }
	| { userId: string; via: 'wizard'; /** sha256 of the bootstrap token */ b: string };

export function setSetupCookie(rt: Runtime, event: RequestEvent, claim: SetupClaim) {
	event.cookies.set(SETUP_COOKIE, signToken(rt.keys, 'setup', claim, 60 * 60e3), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: rt.config.url.startsWith('https://')
	});
}

export function setupClaim(rt: Runtime, event: RequestEvent): SetupClaim | null {
	const t = event.cookies.get(SETUP_COOKIE);
	const c = t ? verifyToken<SetupClaim>(rt.keys, 'setup', t) : null;
	if (!c || typeof c.userId !== 'string') return null;
	if (c.via === 'link' && typeof c.linkId === 'string') return c;
	if (c.via === 'invite') return c;
	if (c.via === 'wizard' && typeof c.b === 'string') return c;
	return null;
}

/** A TOTP, passkey or security key: what a password reset must not get around. */
export async function hasSecondFactor(rt: Runtime, userId: string): Promise<boolean> {
	const e = await enrolled(rt, userId);
	return e.totp || e.passkeysUv > 0 || e.securityKeys > 0;
}

/** Whether a setup claim still holds: its link, invite account or wizard is still live. */
async function claimHolds(rt: Runtime, claim: SetupClaim): Promise<boolean> {
	if (claim.via === 'link') {
		const link = await rt.db
			.selectFrom('setup_links')
			.selectAll()
			.where('id', '=', claim.linkId)
			.executeTakeFirst();
		if (!link || link.user_id !== claim.userId) return false;
		if (link.used_at || link.revoked_at || link.expires_at < Date.now()) return false;
		// A reset email never removes MFA: with a second factor, the reset must have passed it.
		if (link.purpose === 'reset' && !claim.second && (await hasSecondFactor(rt, claim.userId)))
			return false;
		return true;
	}
	if (claim.via === 'invite') {
		// Only the account this browser just made from an invite, before it has any way in.
		const u = await getUser(rt, claim.userId);
		if (!u || u.password_hash) return false;
		const pk = await rt.db
			.selectFrom('passkeys')
			.select('id')
			.where('user_id', '=', claim.userId)
			.executeTakeFirst();
		return !pk;
	}
	if (claim.via === 'wizard') {
		const b = await bootstrapRecord(rt);
		if (!b || !safeEqual(b.hash, claim.b)) return false;
		return (await adminUsers(rt)).length === 0;
	}
	return false;
}

/** Whether the signed-in session may add a factor without a further check. */
export async function mayAddFactor(
	rt: Runtime,
	s: NonNullable<App.Locals['session']>
): Promise<boolean> {
	const c = rt.config;
	const cur = currentLevel(c, s.factors);
	if (cur === 'mfa' || cur === 'strong') return true;
	const cap = capability(await enrolled(rt, s.user.id), levelOptions(c));
	// A password-only user's first second factor, when inline enrolment is on.
	if (c.auth.inlineEnrolment && (cap === 'basic' || cap === null)) return true;
	// A session created from a setup link in the last 30 minutes.
	return s.factors.some((f) => f.m === 'link' && Date.now() - f.at < 30 * 60e3);
}

export async function setupContext(event: RequestEvent): Promise<{
	user: { id: string; username: string; name: string };
	done?: () => Promise<void>;
} | null> {
	const { rt, session } = event.locals;
	const claim = setupClaim(rt, event);
	if (claim && (await claimHolds(rt, claim))) {
		const u = await getUser(rt, claim.userId);
		if (u && !u.disabled_at) {
			return {
				user: u,
				done: async () => {
					if (claim.via === 'link')
						await rt.db
							.updateTable('setup_links')
							.set({ used_at: Date.now() })
							.where('id', '=', claim.linkId)
							.execute();
					await rt.db.updateTable('users').set({ invited: 0 }).where('id', '=', u.id).execute();
					event.cookies.delete(SETUP_COOKIE, { path: '/' });
				}
			};
		}
	}
	if (session && (await mayAddFactor(rt, session))) return { user: session.user };
	return null;
}
