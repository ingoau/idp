// "Forgot password": always the same answer, whether or not the account exists.
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { findUserByLogin } from '#lib/server/services/directory.ts';
import { createSetupLink } from '#lib/server/services/accounts.ts';
import { check, fail as rlFail } from '#lib/server/auth/ratelimit.ts';

const RESEND_S = 60;

function canEmail(c: App.Locals['rt']['config']) {
	return !!c.smtp && c.auth.emailReset && !c.auth.passkeysOnly;
}

export const load: PageServerLoad = async ({ locals, url }) => ({
	login: url.searchParams.get('login') ?? '',
	email: canEmail(locals.rt.config)
});

export const actions: Actions = {
	default: async ({ locals, request }) => {
		const { rt } = locals;
		const fd = await request.formData();
		const login = String(fd.get('login') ?? '').trim();
		if (!login) return fail(400, { error: 'Type your username or email' });
		if (!canEmail(rt.config)) return fail(400, { error: 'Email isn’t set up here' });
		const key = login.toLowerCase();
		const limit = await check(rt, 'reset', key, locals.ip);
		const waitMs = Math.max(limit.waitMs, limit.ipWaitMs);
		if (waitMs <= 0) {
			// Every send counts, so repeats slow down; the answer never changes.
			await rlFail(rt, 'reset', key, locals.ip);
			const user = await findUserByLogin(rt, login);
			// Only to an address we know is theirs: an unverified one could be anyone's.
			if (user?.email && user.email_verified && !user.disabled_at) {
				await createSetupLink(rt, user.id, {
					purpose: 'reset',
					email: true,
					actor: {
						id: user.id,
						name: user.name,
						ip: locals.ip,
						userAgent: locals.userAgent,
						via: 'portal'
					}
				}).catch((e) => rt.log.warn({ err: e }, 'reset email failed'));
			}
		}
		return { sent: true, login, resendIn: Math.max(RESEND_S, Math.ceil(waitMs / 1000)) };
	}
};
