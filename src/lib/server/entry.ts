// Shared entry for the dev server middleware, SvelteKit's hooks and the production server.
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defaultOptions, startRuntime, type Runtime, type RuntimeOptions } from './runtime.ts';
import { boot } from './boot.ts';
import { handleRaw } from './http.ts';

export function optionsFromEnv(): RuntimeOptions {
	const dev = process.env.NODE_ENV !== 'production';
	const o = defaultOptions();
	if (dev) {
		o.configDir = path.resolve(process.env.IDP_CONFIG_DIR ?? 'dev/config.d');
		o.dataDir = path.resolve(process.env.IDP_DATA_DIR ?? 'dev/data');
		o.devUrl = process.env.IDP_DEV_URL ?? 'http://localhost:5173';
		o.dev = true;
	}
	return o;
}

export function ensureRuntime(opts: RuntimeOptions = optionsFromEnv()): Promise<Runtime> {
	return startRuntime(opts, boot);
}

export async function raw(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
	const rt = await ensureRuntime();
	return handleRaw(rt, req, res);
}
