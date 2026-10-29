import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import { ensureRuntime, raw } from '#lib/server/entry.ts';
import { locals as buildLocals, securityHeaders } from '#lib/server/web/locals.ts';
import { refCode } from '#lib/server/crypto.ts';

export const init: ServerInit = async () => {
	await ensureRuntime();
	// The production server routes protocol paths through this before SvelteKit.
	globalThis.__idpRaw = raw;
};

export const handle: Handle = async ({ event, resolve }) => {
	const rt = await ensureRuntime();
	await buildLocals(rt, event);
	const response = await resolve(event, {
		filterSerializedResponseHeaders: (name) => name === 'content-type'
	});
	securityHeaders(rt, event, response);
	return response;
};

export const handleError: HandleServerError = async (input) => {
	if (input.kind !== 'unknown') return;
	const { error, event } = input;
	const ref = refCode();
	try {
		const rt = await ensureRuntime();
		rt.log.error({ err: error, ref, path: event.url.pathname }, 'request failed');
		const { audit } = await import('#lib/server/services/audit.ts');
		await audit(rt, {
			action: 'server.error',
			ref,
			details: { path: event.url.pathname, message: (error as Error)?.message }
		});
	} catch {
		/* ignore */
	}
	return { message: 'Something went wrong', ref };
};

declare global {
	var __idpRaw: typeof raw | undefined;
}
