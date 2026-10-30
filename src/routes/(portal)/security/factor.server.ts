// Shared by the Security page and its centred set-up pages (passkey, authenticator app,
// recovery codes, password, app passwords).
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { factorChangeNeeds } from '#lib/server/web/setup.ts';
import { requireUser } from '#lib/server/web/guard.ts';
import { safeReturnTo } from '#lib/server/forwardauth/verify.ts';
import { enrolled } from '#lib/server/auth/enrolment.ts';
import type { Runtime } from '#lib/server/runtime.ts';

/** Adding or removing a factor needs a strong enough session; otherwise sign in again first. */
export async function requireFactorChange(
	event: RequestEvent,
	back = event.url.pathname + event.url.search
) {
	const s = requireUser(event);
	const need = await factorChangeNeeds(event.locals.rt, s);
	// A fresh sign-in (within the sudo window) at the person's usual level first.
	if (need) redirect(303, `/signin?return_to=${encodeURIComponent(back)}&level=${need}&fresh=1`);
	return s;
}

/** Where a set-up page goes when it's done: a safe `return_to`, or the Security page. */
export function returnTo(event: RequestEvent): string {
	return safeReturnTo(event.locals.rt, event.url.searchParams.get('return_to')) ?? '/security';
}

/** How many separate ways this person can sign in (to refuse removing the last one). */
export async function signInWays(rt: Runtime, userId: string) {
	const e = await enrolled(rt, userId);
	return (
		e.passkeysUv +
		e.securityKeys +
		(e.password ? 1 : 0) +
		(e.email ? 1 : 0) +
		e.upstreamTrust.length
	);
}
