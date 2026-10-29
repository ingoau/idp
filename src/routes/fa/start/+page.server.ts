import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { faContinuation, type Continuation } from '#lib/server/web/flow.ts';
import { flowActions, flowLoad } from '#lib/server/web/signin.ts';
import { safeReturnTo } from '#lib/server/forwardauth/verify.ts';

function cont(event: { locals: App.Locals; url: URL }): Continuation {
	const rd = safeReturnTo(event.locals.rt, event.url.searchParams.get('rd'));
	const c = rd ? faContinuation(event.locals.rt, rd) : null;
	if (!c) error(400, 'That address isn’t one of the apps here.');
	return c;
}

export const load: PageServerLoad = async (event) => flowLoad(event, cont(event));
export const actions: Actions = flowActions(cont);
