import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	const c = locals.rt.config.clients.get(params.key);
	if (!c?.launchUrl) error(404, 'Not found');
	redirect(303, c.launchUrl, { external: true });
};
