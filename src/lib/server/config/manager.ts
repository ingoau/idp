// Holds the running config: loads config.d, watches it, keeps the last good config when a
// change is broken, and reconciles renames into the database when a change applies.
import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { structuredPatch } from 'diff';
import { sql } from 'kysely';
import type { Runtime } from '../runtime.ts';
import type { Db } from '../db/index.ts';
import { listConfigFiles, loadRaw, type Problem, type RawConfig } from './load.ts';
import { resolveConfig, type Config } from './resolve.ts';
import { plan, summarize, type PlanLine, type Summary } from './plan.ts';

export interface FileDiff {
	file: string;
	hunks: { oldStart: number; newStart: number; lines: string[] }[];
}

export interface ConfigStatus {
	ok: boolean;
	at: number;
	files: string[];
	problems: Problem[];
	diffs: FileDiff[];
	plan: PlanLine[];
}

const POLL_MS = 15_000;

const textsOf = (raw: RawConfig) => new Map(raw.files.map((f) => [f.rel, f.text]));

export class ConfigManager {
	current!: Config;
	raw!: RawConfig;
	problems: Problem[] = [];
	/** The latest attempted change (shown on the admin Config page). */
	latest?: ConfigStatus;
	private rt: Runtime;
	private watcher?: FSWatcher;
	private timer?: NodeJS.Timeout;
	private poller?: NodeJS.Timeout;
	private changed = new Set<string>();
	/** Texts of the files that make up the running config. */
	private good = new Map<string, string>();
	/** Reloads run one at a time, in order (watcher, admin writes, wizard, importer). */
	private queue: Promise<unknown> = Promise.resolve();
	/** Texts of the files last evaluated, applied or not. */
	private seen = new Map<string, string>();

	constructor(rt: Runtime) {
		this.rt = rt;
	}

	get dir() {
		return this.rt.opts.configDir;
	}

	async init() {
		const res = this.evaluate();
		this.seen = textsOf(res.raw);
		if (res.errors.length) {
			// Start from the last good snapshot if we have one; otherwise run on defaults.
			const snaps = await this.rt.db.selectFrom('config_snapshots').selectAll().execute();
			const overrides = new Map(snaps.map((s) => [path.join(this.dir, s.path), s.text]));
			const fallback = snaps.length ? this.evaluate(overrides, true) : undefined;
			const chosen =
				fallback && !fallback.errors.length ? fallback : this.evaluate(new Map(), true, true);
			// The snapshot is what's running, so later diffs compare against it.
			this.apply(chosen.raw, chosen.config, chosen.problems, chosen === fallback);
			this.latest = {
				ok: false,
				at: Date.now(),
				files: [...new Set(res.errors.map((p) => p.file).filter(Boolean) as string[])],
				problems: res.problems,
				diffs: this.diffsAgainstGood(res.raw),
				plan: []
			};
			this.problems = res.problems;
			this.rt.log.error(
				{ problems: res.errors },
				'config has errors; running the last good config'
			);
		} else {
			await this.commit(res.raw, res.config, res.problems, [...res.raw.files.map((f) => f.rel)]);
		}
		if (this.rt.opts.watch) this.watch();
	}

	private evaluate(overrides?: Map<string, string>, onlyOverrides = false, empty = false) {
		let raw: RawConfig;
		if (empty) raw = loadRaw(this.dir, new Map(), undefined, false);
		else if (onlyOverrides && overrides) raw = loadRaw(this.dir, overrides, undefined, false);
		else raw = loadRaw(this.dir, overrides);
		const { config, problems: semantic } = resolveConfig(raw, { devUrl: this.rt.opts.devUrl });
		config.dir = this.dir;
		const problems = [...raw.problems, ...semantic];
		return { raw, config, problems, errors: problems.filter((p) => p.severity === 'error') };
	}

	private apply(raw: RawConfig, config: Config, problems: Problem[], record = true) {
		const prev = this.current;
		this.raw = raw;
		this.current = config;
		this.problems = problems;
		if (record) this.good = new Map(raw.files.map((f) => [f.rel, f.text]));
		for (const fn of this.rt.hooks.onConfig)
			void Promise.resolve()
				.then(() => fn(config, prev))
				.catch((e) => this.rt.log.error({ err: e }, 'config hook failed'));
	}

	private diffsAgainstGood(raw: RawConfig): FileDiff[] {
		const out: FileDiff[] = [];
		const seen = new Set<string>();
		for (const f of raw.files) {
			seen.add(f.rel);
			const before = this.good.get(f.rel) ?? '';
			if (before === f.text) continue;
			const p = structuredPatch(f.rel, f.rel, before, f.text, '', '', { context: 2 });
			out.push({
				file: f.rel,
				hunks: p.hunks.map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines }))
			});
		}
		for (const [rel, text] of this.good) {
			if (seen.has(rel)) continue;
			const p = structuredPatch(rel, rel, text, '', '', '', { context: 0 });
			out.push({
				file: rel,
				hunks: p.hunks.map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines }))
			});
		}
		return out;
	}

	async lastSummary(): Promise<Summary | undefined> {
		const row = await this.rt.db
			.selectFrom('kv')
			.select('value')
			.where('key', '=', 'config.summary')
			.executeTakeFirst();
		return row ? JSON.parse(row.value) : undefined;
	}

	/** Dry run: what would change if the files on disk were applied now. */
	async plan(): Promise<{ problems: Problem[]; lines: PlanLine[] }> {
		const res = this.evaluate();
		return {
			problems: res.problems,
			lines: res.errors.length ? [] : plan(await this.lastSummary(), res.config)
		};
	}

	private async commit(
		raw: RawConfig,
		config: Config,
		problems: Problem[],
		changedFiles: string[]
	) {
		const lines = plan(await this.lastSummary(), config);
		const diffs = this.good.size ? this.diffsAgainstGood(raw) : [];
		const now = Date.now();
		// One transaction: renames, snapshots and the summary land together or not at all (a
		// crash in between would otherwise re-plan the renames against moved data).
		const orphans = await this.rt.db.transaction().execute(async (tx) => {
			const warnings = await this.reconcile(tx, config, lines);
			await tx.deleteFrom('config_snapshots').execute();
			for (const f of raw.files)
				await tx
					.insertInto('config_snapshots')
					.values({ path: f.rel, text: f.text, at: now })
					.execute();
			const summary = JSON.stringify(summarize(config));
			await tx
				.insertInto('kv')
				.values({ key: 'config.summary', value: summary, updated_at: now })
				.onConflict((oc) => oc.column('key').doUpdateSet({ value: summary, updated_at: now }))
				.execute();
			if (lines.length || diffs.length)
				await tx
					.insertInto('config_events')
					.values({
						at: now,
						ok: 1,
						files: JSON.stringify(changedFiles),
						summary: JSON.stringify({ plan: lines, diffs })
					})
					.execute();
			return warnings;
		});
		problems = [...problems, ...orphans];
		// Only once it's committed does the running config switch over.
		this.apply(raw, config, problems);
		this.latest = { ok: true, at: now, files: changedFiles, problems, diffs, plan: lines };
		if (lines.length) this.rt.log.info({ plan: lines }, 'config applied');
	}

	/**
	 * Move DB records for renamed groups and clients; make sure every client has state.
	 * Returns warnings about orphaned data (kept, but granting nothing).
	 */
	private async reconcile(tx: Db, config: Config, lines: PlanLine[]): Promise<Problem[]> {
		// Rows already under the new key (left over from an earlier item with that name) win
		// a clash; the moved duplicates go. A UNIQUE error here would stop every restart.
		const move = async (table: string, col: string, from: string, to: string) => {
			await sql`UPDATE OR IGNORE ${sql.table(table)} SET ${sql.ref(col)} = ${to} WHERE ${sql.ref(col)} = ${from}`.execute(
				tx
			);
			await sql`DELETE FROM ${sql.table(table)} WHERE ${sql.ref(col)} = ${from}`.execute(tx);
		};
		for (const l of lines) {
			if (l.op !== '>') continue;
			const from = l.from ?? l.detail!.replace('renamed from ', '');
			if (l.kind === 'group') {
				await move('memberships', 'group_key', from, l.key);
				await move('join_requests', 'group_key', from, l.key);
				const invites = await tx
					.selectFrom('invites')
					.select(['id', 'groups'])
					.where('groups', 'like', `%${JSON.stringify(from)}%`)
					.execute();
				for (const inv of invites) {
					const gs = JSON.parse(inv.groups) as string[];
					if (!Array.isArray(gs) || !gs.includes(from)) continue;
					const next = [...new Set(gs.map((g) => (g === from ? l.key : g)))];
					await tx
						.updateTable('invites')
						.set({ groups: JSON.stringify(next) })
						.where('id', '=', inv.id)
						.execute();
				}
			} else if (l.kind === 'client') {
				// The secret generation travels with the client.
				const st = await tx
					.selectFrom('client_state')
					.select('client_key')
					.where('client_key', '=', from)
					.executeTakeFirst();
				if (st) await tx.deleteFrom('client_state').where('client_key', '=', l.key).execute();
				await move('client_state', 'client_key', from, l.key);
				await move('consents', 'client_key', from, l.key);
				await move('pins', 'item', from, l.key);
				await move('app_passwords', 'client_key', from, l.key);
				await move('client_logins', 'client_key', from, l.key);
				await move('redirect_blocks', 'client_key', from, l.key);
			}
		}
		for (const c of config.clients.values())
			await tx
				.insertInto('client_state')
				.values({ client_key: c.key, generation: 1 })
				.onConflict((oc) => oc.column('client_key').doNothing())
				.execute();
		const db = tx;
		const warnings: Problem[] = [];
		// Orphans: memberships of groups that no longer exist are kept, but grant nothing.
		const orphan = await db
			.selectFrom('memberships')
			.select(['group_key', db.fn.countAll<number>().as('n')])
			.where('group_key', 'not in', [...config.groups.keys(), '__none__'])
			.groupBy('group_key')
			.execute();
		for (const o of orphan)
			warnings.push({
				message: `${o.n} membership${o.n === 1 ? '' : 's'} of removed group ${o.group_key} are kept but grant nothing`,
				hint: 'Add the group back to restore them',
				severity: 'warning'
			});
		const orphanAttrs = await db
			.selectFrom('attribute_values')
			.select(['attr_key', db.fn.countAll<number>().as('n')])
			.where('attr_key', 'not in', [...config.attributes.keys(), '__none__'])
			.groupBy('attr_key')
			.execute();
		for (const o of orphanAttrs)
			warnings.push({
				message: `${o.n} stored value${o.n === 1 ? '' : 's'} of removed attribute ${o.attr_key} ${o.n === 1 ? 'is' : 'are'} kept but not released`,
				hint: 'Add the attribute back to restore them',
				severity: 'warning'
			});
		return warnings;
	}

	/** Run one reload at a time; a later call waits for the one in progress. */
	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => undefined);
		return run;
	}

	/** Whether the files on disk are exactly `ref` (by default the last evaluated set). */
	private unchangedOnDisk(ref = this.seen): boolean {
		const files = listConfigFiles(this.dir);
		if (files.length !== ref.size) return false;
		for (const abs of files) {
			const rel = path.relative(this.dir, abs);
			let text: string;
			try {
				text = fs.readFileSync(abs, 'utf8');
			} catch {
				return false;
			}
			if (ref.get(rel) !== text) return false;
		}
		return true;
	}

	reload(changedFiles: string[] = []): Promise<ConfigStatus> {
		return this.serial(() => this.reloadNow(changedFiles));
	}

	/** From the watcher: skipped when the files are what's already running (e.g. our own write). */
	private reloadFromWatcher(files: string[]) {
		void this.serial(async () => {
			if (this.unchangedOnDisk()) return;
			await this.reloadNow(files);
		}).catch((e) => this.rt.log.error({ err: e }, 'config reload failed'));
	}

	private async reloadNow(changedFiles: string[]): Promise<ConfigStatus> {
		try {
			return await this.reloadInner(changedFiles);
		} catch (e) {
			this.rt.log.error({ err: e }, 'applying config failed');
			this.latest = {
				ok: false,
				at: Date.now(),
				files: changedFiles,
				problems: [
					{
						message: `The change couldn't be applied: ${(e as Error).message}`,
						severity: 'error'
					}
				],
				diffs: [],
				plan: []
			};
			this.rt.bus.publish({ type: 'config-changed', ok: false });
			return this.latest;
		}
	}

	private async reloadInner(changedFiles: string[]): Promise<ConfigStatus> {
		const res = this.evaluate();
		this.seen = textsOf(res.raw);
		if (res.errors.length) {
			const files = [
				...new Set([
					...changedFiles,
					...(res.errors.map((p) => p.file).filter(Boolean) as string[])
				])
			];
			this.latest = {
				ok: false,
				at: Date.now(),
				files,
				problems: res.problems,
				diffs: this.diffsAgainstGood(res.raw),
				plan: []
			};
			await this.rt.db
				.insertInto('config_events')
				.values({
					at: Date.now(),
					ok: 0,
					files: JSON.stringify(files),
					summary: JSON.stringify({ problems: res.problems })
				})
				.execute();
			this.rt.log.warn({ problems: res.errors }, 'config change not applied');
			this.rt.bus.publish({ type: 'config-changed', ok: false });
			return this.latest;
		}
		await this.commit(res.raw, res.config, res.problems, changedFiles);
		this.rt.bus.publish({ type: 'config-changed', ok: true });
		this.rt.bus.publish({ type: 'apps-changed' });
		return this.latest!;
	}

	private watch() {
		if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
		this.watcher = chokidar.watch(this.dir, {
			ignoreInitial: true,
			ignored: (p) =>
				/(^|[/\\])(\.|#)|~$|\.sw[px]$|\.tmp$|[/\\]4913$/.test(path.relative(this.dir, p)),
			awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }
		});
		this.watcher.on('all', (_ev, p) => {
			if (!/\.ya?ml$/.test(p)) return;
			this.changed.add(path.relative(this.dir, p));
			clearTimeout(this.timer);
			this.timer = setTimeout(() => {
				const files = [...this.changed];
				this.changed.clear();
				this.reloadFromWatcher(files);
			}, 500);
		});
		// Events don't arrive for every way files change: a Kubernetes ConfigMap swaps a
		// `..data` symlink, and some network filesystems send nothing. Poll as a fallback.
		this.poller = setInterval(() => {
			if (this.unchangedOnDisk()) return;
			this.reloadFromWatcher([]);
		}, POLL_MS);
		this.poller.unref?.();
	}

	isWritableDir(): boolean {
		try {
			fs.mkdirSync(this.dir, { recursive: true });
			fs.accessSync(this.dir, fs.constants.W_OK);
			return true;
		} catch {
			return false;
		}
	}

	async stop() {
		clearTimeout(this.timer);
		clearInterval(this.poller);
		await this.watcher?.close();
	}
}
