// The wizard's plumbing checks, run on demand ("Run again").
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { wizardAccess } from '#lib/server/web/wizard.ts';
import { runChecks } from '#lib/server/services/checks.ts';

export const GET: RequestHandler = async (event) => {
	const { rt } = event.locals;
	const access = await wizardAccess(rt, event);
	if (access.kind !== 'wizard' || !access.adminDone) error(403, 'Open the setup link first');
	const now = Number(event.url.searchParams.get('now')) || undefined;
	const origin = event.url.searchParams.get('origin') ?? event.url.origin;
	const checks = await runChecks(rt, {
		origin,
		ip: event.locals.ip,
		untrustedForward: event.locals.untrustedForward,
		browserNow: now
	});
	return json({ checks }, { headers: { 'cache-control': 'no-store' } });
};
