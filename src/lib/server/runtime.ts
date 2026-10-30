// The one long-lived object: config, database, keys, event bus and protocol servers.
// It lives on globalThis so the dev server's middleware and SvelteKit's SSR modules
// (which Vite may load as separate module instances) share it.
import path from 'node:path';
import type Database from 'better-sqlite3';
import { openDb, type Db } from './db/index.ts';
import { loadKeys, type Keys } from './crypto.ts';
import { Bus } from './bus.ts';
import { log } from './log.ts';
import type { Config } from './config/resolve.ts';
import type { Problem } from './config/load.ts';
import { ConfigManager } from './config/manager.ts';
import { idpVersion } from './version.ts';

export interface RuntimeOptions {
	configDir: string;
	dataDir: string;
	/** Used when server.url isn't set (dev server). */
	devUrl?: string;
	dev?: boolean;
	/** Start LDAP listeners, workers and timers. Off for the CLI. */
	services?: boolean;
	watch?: boolean;
}

export interface ServiceHooks {
	/** Called after config changes; each module registers what it needs. */
	onConfig: ((c: Config, prev: Config | undefined) => void | Promise<void>)[];
	stop: (() => void | Promise<void>)[];
}

export class Runtime {
	readonly opts: RuntimeOptions;
	readonly db: Db;
	readonly sqlite: Database.Database;
	readonly keys: Keys;
	readonly bus = new Bus();
	readonly log = log;
	readonly configs: ConfigManager;
	readonly hooks: ServiceHooks = { onConfig: [], stop: [] };
	readonly startedAt = Date.now();
	readonly version = idpVersion();
	/** Per-process secret for headers the raw HTTP layer passes to SvelteKit. */
	readonly internalNonce = crypto.randomUUID();
	/** Free-form per-feature state (caches etc.), keyed by feature. */
	readonly state = new Map<string, unknown>();

	constructor(opts: RuntimeOptions) {
		this.opts = opts;
		const { db, sqlite } = openDb(path.join(opts.dataDir, 'idp.db'));
		this.db = db;
		this.sqlite = sqlite;
		this.keys = loadKeys(opts.dataDir);
		this.configs = new ConfigManager(this);
	}

	get config(): Config {
		return this.configs.current;
	}
	get configProblems(): Problem[] {
		return this.configs.problems;
	}

	feature<T>(key: string, init: () => T): T {
		if (!this.state.has(key)) this.state.set(key, init());
		return this.state.get(key) as T;
	}

	private stopping?: Promise<void>;

	/** Stop once: run stop hooks (each on its own), then always close the database. */
	stop(): Promise<void> {
		this.stopping ??= (async () => {
			for (const fn of [...this.hooks.stop].reverse()) {
				try {
					await fn();
				} catch (e) {
					this.log.error({ err: e }, 'stop hook failed');
				}
			}
			try {
				await this.configs.stop();
			} catch (e) {
				this.log.error({ err: e }, 'stopping the config watcher failed');
			}
			if (this.sqlite.open) this.sqlite.close();
		})();
		return this.stopping;
	}
}

declare global {
	var __idp: Runtime | undefined;
	var __idpStarting: Promise<Runtime> | undefined;
}

export function runtime(): Runtime {
	if (!globalThis.__idp) throw new Error('idp runtime not started');
	return globalThis.__idp;
}

export function hasRuntime(): boolean {
	return !!globalThis.__idp;
}

/** Start (once) and return the runtime. Feature modules are wired in boot.ts. */
export async function startRuntime(
	opts: RuntimeOptions,
	boot?: (rt: Runtime) => Promise<void>
): Promise<Runtime> {
	if (globalThis.__idp) return globalThis.__idp;
	globalThis.__idpStarting ??= (async () => {
		const rt = new Runtime(opts);
		try {
			await rt.configs.init();
			if (boot) await boot(rt);
		} catch (e) {
			// Don't cache a failed start: the next request tries again.
			globalThis.__idpStarting = undefined;
			await rt.stop().catch(() => {});
			throw e;
		}
		globalThis.__idp = rt;
		return rt;
	})();
	return globalThis.__idpStarting;
}

export function defaultOptions(env = process.env): RuntimeOptions {
	return {
		configDir: path.resolve(env.IDP_CONFIG_DIR ?? '/config/config.d'),
		dataDir: path.resolve(env.IDP_DATA_DIR ?? '/data'),
		services: true,
		watch: true
	};
}
