// Who may register a passkey right now: a signed-in user (with the right session), someone
// holding a setup link, or the first admin in the setup wizard.
import type { RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import { signToken, verifyToken } from '../crypto.ts';
import { capability, currentLevel, levelOptions } from '../auth/levels.ts';
import { enrolled } from '../auth/enrolment.ts';
import { getUser } from '../services/directory.ts';

export const SETUP_COOKIE = 'idp_setup';

export interface SetupClaim {
	userId: string;
	linkId: string | null; // setup_links.id, or null for the wizard
}

export function setSetupCookie(rt: Runtime, event: RequestEvent, claim: SetupClaim) {
	event.cookies.set(SETUP_COOKIE, signToken(rt.keys, claim, 60 * 60e3), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: rt.config.url.startsWith('https://')
	});
}

export function setupClaim(rt: Runtime, event: RequestEvent): SetupClaim | null {
	const t = event.cookies.get(SETUP_COOKIE);
	return t ? verifyToken<SetupClaim>(rt.keys, t) : null;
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

export async function setupContext(
	event: RequestEvent
): Promise<{
	user: { id: string; username: string; name: string };
	done?: () => Promise<void>;
} | null> {
	const { rt, session } = event.locals;
	const claim = setupClaim(rt, event);
	if (claim) {
		const u = await getUser(rt, claim.userId);
		if (u && !u.disabled_at) {
			if (claim.linkId) {
				const link = await rt.db
					.selectFrom('setup_links')
					.selectAll()
					.where('id', '=', claim.linkId)
					.executeTakeFirst();
				if (!link || link.used_at || link.revoked_at || link.expires_at < Date.now()) return null;
			}
			return {
				user: u,
				done: async () => {
					if (claim.linkId)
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
