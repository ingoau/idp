// Route guards: signed in, admin (at admin.level), and sensitive actions (sudo window).
import { error, json, redirect, type RequestEvent } from '@sveltejs/kit';
import { requirementMet } from '../auth/levels.ts';
import type { Actor } from '../services/audit.ts';
import type { SessionWithUser } from '../auth/sessions.ts';

export function requireUser(event: RequestEvent): SessionWithUser {
	const s = event.locals.session;
	if (!s)
		redirect(303, `/signin?return_to=${encodeURIComponent(event.url.pathname + event.url.search)}`);
	return s;
}

export function actorOf(event: RequestEvent, via: Actor['via'] = 'portal'): Actor {
	const s = event.locals.session;
	return {
		id: s?.user.id ?? null,
		name: s?.user.name ?? null,
		ip: event.locals.ip,
		userAgent: event.locals.userAgent,
		via
	};
}

/** Admins (and managers for their scoped pages) need admin.level, e.g. mfa. */
export function requireAdminLevel(event: RequestEvent): SessionWithUser {
	const s = requireUser(event);
	const c = event.locals.rt.config;
	if (!requirementMet(c, s.factors, { level: c.admin.level }))
		redirect(
			303,
			`/signin?return_to=${encodeURIComponent(event.url.pathname + event.url.search)}&level=${c.admin.level}`
		);
	return s;
}

export function requireAdmin(event: RequestEvent): SessionWithUser {
	const s = requireAdminLevel(event);
	if (!event.locals.perms.admin) error(403, 'Only admins can open this page');
	return s;
}

/** Remaining sudo time in ms (0 = locked). */
export function sudoRemaining(event: RequestEvent): number {
	const s = event.locals.session;
	if (!s) return 0;
	const c = event.locals.rt.config;
	const opts = { level: c.admin.sensitiveLevel, maxAge: c.admin.sudoWindowMs };
	if (!requirementMet(c, s.factors, opts)) return 0;
	// Time left until the freshest qualifying factor ages out.
	const newest = Math.max(
		...s.factors
			.filter(
				(f) => f.m === 'passkey' || f.m === 'security_key' || f.m === 'totp' || f.m === 'password'
			)
			.map((f) => f.at)
	);
	return Math.max(0, newest + c.admin.sudoWindowMs - Date.now());
}

export class SudoRequired extends Error {}

/** For sensitive actions. Form actions return `fail(403, { sudo: true })` from this. */
export function needsSudo(event: RequestEvent): boolean {
	return sudoRemaining(event) <= 0;
}

export function sudoJson() {
	return json({ sudo: true, message: 'Use your passkey to unlock this' }, { status: 403 });
}
