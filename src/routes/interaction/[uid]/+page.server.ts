import { error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { continuationFor, type Continuation } from '#lib/server/web/flow.ts';
import { flowActions, flowLoad } from '#lib/server/web/signin.ts';

function cont(event: Parameters<PageServerLoad>[0]): Continuation {
	const c = continuationFor(event.locals.rt, event.locals.interaction);
	if (!c || event.locals.interaction?.uid !== event.params.uid)
		error(410, 'This sign-in link has expired. Go back to the app and start again.');
	return c;
}

export const load: PageServerLoad = async (event) => flowLoad(event, cont(event));
export const actions: Actions = flowActions((e) => cont(e as Parameters<PageServerLoad>[0]));
