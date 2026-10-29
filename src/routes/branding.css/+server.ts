// The admin's custom CSS from `branding.css`, served after the built-in styles.
// External resources are removed here too (the CSP also blocks them).
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
	const css = (locals.rt.config.branding.css ?? '')
		.replace(/@import[^;]*;?/gi, '/* @import removed */')
		.replace(/url\(\s*(['"]?)(?!data:)(?:[a-z]+:)?\/\/[^)]*\)/gi, 'none');
	return new Response(css, {
		headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }
	});
};
