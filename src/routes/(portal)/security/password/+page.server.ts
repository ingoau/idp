import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { checkPassword, setPassword } from '#lib/server/auth/factors.ts';
import { notifyNewFactor } from '#lib/server/auth/passkeys.ts';
import { actorOf } from '#lib/server/web/guard.ts';
import { requireFactorChange, returnTo } from '../factor.server.ts';

export const load: PageServerLoad = async (event) => {
	const s = await requireFactorChange(event);
	const c = event.locals.rt.config;
	if (c.auth.passkeysOnly) redirect(303, '/security');
	return {
		has: !!s.user.password_hash,
		rules: {
			min: c.auth.password.minLength,
			max: c.auth.password.maxLength,
			breached: c.auth.password.checkBreached
		},
		returnTo: returnTo(event)
	};
};

export const actions: Actions = {
	default: async (event) => {
		const s = await requireFactorChange(event);
		const { rt } = event.locals;
		if (rt.config.auth.passkeysOnly) return fail(400, { error: 'Passwords are turned off here' });
		const fd = await event.request.formData();
		const pw = String(fd.get('password') ?? '');
		const again = String(fd.get('again') ?? '');
		const r = await checkPassword(rt, pw);
		if (!r.long)
			return fail(400, { error: `Use at least ${rt.config.auth.password.minLength} characters` });
		if (!r.short)
			return fail(400, { error: `Keep it under ${rt.config.auth.password.maxLength} characters` });
		if (r.breached)
			return fail(400, {
				breached: true,
				error: 'That password shows up in known data breaches. Pick another one.'
			});
		if (pw !== again) return fail(400, { error: 'The two boxes don’t match' });
		const had = !!s.user.password_hash;
		await setPassword(rt, s.user.id, pw, actorOf(event));
		if (!had) await notifyNewFactor(rt, s.user.id, 'password');
		else rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		redirect(303, returnTo(event));
	}
};
