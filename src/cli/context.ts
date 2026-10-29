// What CLI commands run against: the same config dir and data dir as the server.
// Defaults are the container's (/config/config.d, /data) unless IDP_CONFIG_DIR / IDP_DATA_DIR
// say otherwise, whatever NODE_ENV is.
import os from 'node:os';
import path from 'node:path';
import {
	defaultOptions,
	startRuntime,
	type Runtime,
	type RuntimeOptions
} from '../lib/server/runtime.ts';
import { boot } from '../lib/server/boot.ts';
import { loadRaw, type Problem, type RawConfig } from '../lib/server/config/load.ts';
import { resolveConfig, type Config } from '../lib/server/config/resolve.ts';
import { openDb } from '../lib/server/db/index.ts';
import type { Actor } from '../lib/server/services/audit.ts';

export function cliOptions(env = process.env): RuntimeOptions {
	const o = defaultOptions(env);
	return { ...o, devUrl: env.IDP_DEV_URL, services: false, watch: false };
}

export function cliActor(): Actor {
	let who = 'unknown';
	try {
		who = os.userInfo().username;
	} catch {
		/* no passwd entry in some containers */
	}
	return { id: null, name: `cli (${who})`, via: 'cli' };
}

/** Load + resolve config.d without touching the database. */
export function loadConfig(opts = cliOptions()): {
	raw: RawConfig;
	config: Config;
	problems: Problem[];
} {
	const raw = loadRaw(opts.configDir);
	const { config, problems } = resolveConfig(raw, { devUrl: opts.devUrl });
	config.dir = opts.configDir;
	return { raw, config, problems: [...raw.problems, ...problems] };
}

/** The config that is currently applied, rebuilt from the snapshots the server stores. */
export async function appliedConfig(
	db: ReturnType<typeof openDb>['db'],
	opts = cliOptions()
): Promise<Config | undefined> {
	const snaps = await db.selectFrom('config_snapshots').selectAll().execute();
	if (!snaps.length) return undefined;
	const overrides = new Map(snaps.map((s) => [path.join(opts.configDir, s.path), s.text]));
	const raw = loadRaw(path.join(opts.configDir, '.idp-nonexistent'), overrides);
	raw.dir = opts.configDir;
	const { config } = resolveConfig(raw, { devUrl: opts.devUrl });
	config.dir = opts.configDir;
	return config;
}

export function openData(opts = cliOptions()) {
	return openDb(path.join(opts.dataDir, 'idp.db'));
}

let rt: Runtime | undefined;

/** The full runtime (config applied to the DB, OIDC keys), without listeners or timers. */
export async function runtime(): Promise<Runtime> {
	rt ??= await startRuntime(cliOptions(), boot);
	return rt;
}

export async function shutdown() {
	if (rt) await rt.stop();
}

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
export const c = {
	dim: (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s),
	bold: (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s),
	red: (s: string) => (tty ? `\x1b[31m${s}\x1b[0m` : s),
	yellow: (s: string) => (tty ? `\x1b[33m${s}\x1b[0m` : s),
	green: (s: string) => (tty ? `\x1b[32m${s}\x1b[0m` : s)
};

export function formatProblem(p: Problem, dir?: string): string {
	const where = p.file ? `${dir ? path.join(dir, p.file) : p.file}:${p.line ?? 1}: ` : '';
	const sev = p.severity === 'error' ? '' : c.yellow('warning: ');
	return `${where}${sev}${p.message}${p.hint ? c.dim(` (${p.hint})`) : ''}`;
}

export class CliError extends Error {
	code: number;
	constructor(message: string, code = 1) {
		super(message);
		this.code = code;
	}
}
