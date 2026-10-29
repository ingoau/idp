import type { Actions, PageServerLoad } from './$types';
import { newRecoveryCodes, recoveryStatus } from '#lib/server/auth/factors.ts';
import { notifyNewFactor } from '#lib/server/auth/passkeys.ts';
import { actorOf } from '#lib/server/web/guard.ts';
import { requireFactorChange, returnTo } from '../factor.server.ts';

export const load: PageServerLoad = async (event) => {
	const s = await requireFactorChange(event);
	return { existing: await recoveryStatus(event.locals.rt, s.user.id), returnTo: returnTo(event) };
};

export const actions: Actions = {
	default: async (event) => {
		const s = await requireFactorChange(event);
		const { rt } = event.locals;
		const codes = await newRecoveryCodes(rt, s.user.id, actorOf(event));
		await notifyNewFactor(rt, s.user.id, 'recovery_codes');
		return { codes };
	}
};
