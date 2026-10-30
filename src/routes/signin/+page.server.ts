import type { Actions, PageServerLoad } from './$types';
import type { Continuation } from '#lib/server/web/flow.ts';
import { flowActions, flowLoad } from '#lib/server/web/signin.ts';
import { safeReturnTo } from '#lib/server/forwardauth/verify.ts';

function cont(event: { locals: App.Locals; url: URL }): Continuation {
	const returnTo = safeReturnTo(event.locals.rt, event.url.searchParams.get('return_to')) ?? '/';
	const level = event.url.searchParams.get('level');
	return {
		kind: 'portal',
		returnTo,
		level: level === 'mfa' || level === 'strong' ? level : undefined,
		// `fresh=1`: confirm again now (factor changes need a sign-in within the sudo window).
		maxAge: event.url.searchParams.get('fresh')
			? event.locals.rt.config.admin.sudoWindowMs
			: undefined
	};
}

export const load: PageServerLoad = async (event) => flowLoad(event, cont(event));
export const actions: Actions = flowActions(cont);
