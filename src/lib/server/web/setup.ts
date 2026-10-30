// Who may register a passkey right now: a signed-in user (with the right session), someone
// holding a setup link, or the first admin in the setup wizard.
import type { RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import { safeEqual, signToken, verifyToken } from '../crypto.ts';
import { capability, levelOptions, satisfies } from '../auth/levels.ts';
import type { Level } from '../config/schema.ts';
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

/**
 * What a signed-in session still needs before it may change factors: null when it may now,
 * else the level to confirm again (freshly, within admin.sudo_window). A week-old session
 * never adds or removes factors on its own; a fresh one at the user's usual level does.
 */
export async function factorChangeNeeds(
	rt: Runtime,
	s: NonNullable<App.Locals['session']>
): Promise<Level | null> {
	const c = rt.config;
	const now = Date.now();
	// A session that just came from a setup link or invite (and nothing else could sign in).
	if (s.factors.some((f) => f.m === 'link' && now - f.at < LINK_WINDOW_MS)) return null;
	const opts = levelOptions(c);
	const cap = capability(await enrolled(rt, s.user.id), opts);
	// A password-only user's first second factor, when inline enrolment is on.
	const need: Level = cap === 'basic' || cap === null ? 'basic' : 'mfa';
	if (need === 'basic' && !c.auth.inlineEnrolment) {
		// Without inline enrolment only a fresh mfa session (e.g. via a trusted upstream) may.
		return satisfies(s.factors, 'mfa', c.admin.sudoWindowMs, opts, now) ? null : 'mfa';
	}
	return satisfies(s.factors, need, c.admin.sudoWindowMs, opts, now) ? null : need;
}

/** How long a setup link / invite session may add factors without signing in again. */
export const LINK_WINDOW_MS = 30 * 60e3;

/** Whether the signed-in session may add (or remove) a factor without a further check. */
export async function mayAddFactor(
	rt: Runtime,
	s: NonNullable<App.Locals['session']>
): Promise<boolean> {
	return (await factorChangeNeeds(rt, s)) === null;
}

/**
 * Whether the account's only way in is the factor just created (`kind`), so a setup link or
 * invite session may vouch for it ("link" factor). An account with anything else must use it.
 */
export async function soleFactor(
	rt: Runtime,
	userId: string,
	kind: 'passkey' | 'password'
): Promise<boolean> {
	const u = await getUser(rt, userId);
	if (!u) return false;
	const e = await enrolled(rt, userId);
	const passkeys = e.passkeysUv + e.securityKeys;
	if (e.totp || e.upstreamTrust.length) return false;
	return kind === 'passkey' ? passkeys === 1 && !u.password_hash : passkeys === 0;
}

export interface SetupContext {
	user: { id: string; username: string; name: string };
	/** The setup claim this came from, or 'session' for a signed-in user. */
	via: SetupClaim['via'] | 'session';
	/** Setup links: the purpose (a reset never vouches for the new factor). */
	purpose?: string;
	/** Claim the setup link before the ceremony (once, atomically); false = already used. */
	claim?: () => Promise<boolean>;
	/** Give the claim back when the ceremony failed. */
	release?: () => Promise<void>;
	done?: () => Promise<void>;
}

export async function setupContext(event: RequestEvent): Promise<SetupContext | null> {
	const { rt, session } = event.locals;
	const claim = setupClaim(rt, event);
	if (claim && (await claimHolds(rt, claim))) {
		const u = await getUser(rt, claim.userId);
		if (u && !u.disabled_at) {
			let purpose: string | undefined;
			if (claim.via === 'link') {
				const link = await rt.db
					.selectFrom('setup_links')
					.select('purpose')
					.where('id', '=', claim.linkId)
					.executeTakeFirst();
				purpose = link?.purpose;
			}
			return {
				user: u,
				via: claim.via,
				purpose,
				claim:
					claim.via === 'link'
						? async () => {
								const { useSetupLink } = await import('../services/accounts.ts');
								return useSetupLink(rt, claim.linkId);
							}
						: undefined,
				release:
					claim.via === 'link'
						? async () => {
								const { releaseSetupLink } = await import('../services/accounts.ts');
								await releaseSetupLink(rt, claim.linkId);
							}
						: undefined,
				done: async () => {
					await rt.db.updateTable('users').set({ invited: 0 }).where('id', '=', u.id).execute();
					event.cookies.delete(SETUP_COOKIE, { path: '/' });
				}
			};
		}
	}
	if (session && (await mayAddFactor(rt, session))) return { user: session.user, via: 'session' };
	return null;
}
