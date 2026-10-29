// Profile photos are stored as small data URLs on the user row and served from here.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.session) error(401, 'Sign in first');
	const u = await locals.rt.db
		.selectFrom('users')
		.select('avatar')
		.where('id', '=', params.id)
		.executeTakeFirst();
	const m = u?.avatar?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
	if (!m) error(404, 'No photo');
	const etag = `"${m[2].length.toString(36)}-${m[2].slice(-16).replace(/[^A-Za-z0-9]/g, '')}"`;
	const headers = {
		'content-type': m[1],
		'cache-control': 'private, no-cache',
		etag,
		'x-content-type-options': 'nosniff'
	};
	if (request.headers.get('if-none-match') === etag)
		return new Response(null, { status: 304, headers });
	return new Response(Buffer.from(m[2], 'base64'), { headers });
};
