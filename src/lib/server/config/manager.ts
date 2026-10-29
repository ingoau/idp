// Holds the running config: loads config.d, watches it, keeps the last good config when a
// change is broken, and reconciles renames into the database when a change applies.
import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { structuredPatch } from 'diff';
import type { Runtime } from '../runtime.ts';
import { loadRaw, type Problem, type RawConfig } from './load.ts';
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

export class ConfigManager {
	current!: Config;
	raw!: RawConfig;
	problems: Problem[] = [];
	/** The latest attempted change (shown on the admin Config page). */
	latest?: ConfigStatus;
	private rt: Runtime;
	private watcher?: FSWatcher;
	private timer?: NodeJS.Timeout;
	private changed = new Set<string>();
	/** Texts of the files that make up the running config. */
	private good = new Map<string, string>();

	constructor(rt: Runtime) {
		this.rt = rt;
	}

	get dir() {
		return this.rt.opts.configDir;
	}

	async init() {
		const res = this.evaluate();
		if (res.errors.length) {
			// Start from the last good snapshot if we have one; otherwise run on defaults.
			const snaps = await this.rt.db.selectFrom('config_snapshots').selectAll().execute();
			const overrides = new Map(snaps.map((s) => [path.join(this.dir, s.path), s.text]));
			const fallback = snaps.length ? this.evaluate(overrides, true) : undefined;
			const chosen =
				fallback && !fallback.errors.length ? fallback : this.evaluate(new Map(), true, true);
			this.apply(chosen.raw, chosen.config, chosen.problems, false);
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
		if (empty) raw = loadRaw(path.join(this.dir, '.idp-nonexistent'));
		else if (onlyOverrides && overrides) {
			raw = loadRaw(path.join(this.dir, '.idp-nonexistent'), overrides);
			raw.dir = this.dir;
		} else raw = loadRaw(this.dir, overrides);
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
		for (const fn of this.rt.hooks.onConfig) {
			try {
				void fn(config, prev);
			} catch (e) {
				this.rt.log.error({ err: e }, 'config hook failed');
			}
		}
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
		await this.reconcile(config, lines);
		this.apply(raw, config, problems);
		const now = Date.now();
		const db = this.rt.db;
		await db.transaction().execute(async (tx) => {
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
		});
		this.latest = { ok: true, at: now, files: changedFiles, problems, diffs, plan: lines };
		if (lines.length) this.rt.log.info({ plan: lines }, 'config applied');
	}

	/** Move DB records for renamed groups and clients; make sure every client has state. */
	private async reconcile(config: Config, lines: PlanLine[]) {
		const db = this.rt.db;
		await db.transaction().execute(async (tx) => {
			for (const l of lines) {
				if (l.op !== '>') continue;
				const from = l.detail!.replace('renamed from ', '');
				if (l.kind === 'group') {
					await tx
						.updateTable('memberships')
						.set({ group_key: l.key })
						.where('group_key', '=', from)
						.execute();
					await tx
						.updateTable('join_requests')
						.set({ group_key: l.key })
						.where('group_key', '=', from)
						.execute();
				} else if (l.kind === 'client') {
					await tx
						.updateTable('consents')
						.set({ client_key: l.key })
						.where('client_key', '=', from)
						.execute();
					await tx.updateTable('pins').set({ item: l.key }).where('item', '=', from).execute();
					await tx
						.updateTable('app_passwords')
						.set({ client_key: l.key })
						.where('client_key', '=', from)
						.execute();
					await tx
						.updateTable('client_state')
						.set({ client_key: l.key })
						.where('client_key', '=', from)
						.execute();
				}
			}
			for (const c of config.clients.values())
				await tx
					.insertInto('client_state')
					.values({ client_key: c.key, generation: 1 })
					.onConflict((oc) => oc.column('client_key').doNothing())
					.execute();
		});
		// Orphans: memberships of groups that no longer exist are kept, but grant nothing.
		const orphan = await db
			.selectFrom('memberships')
			.select(['group_key', db.fn.countAll<number>().as('n')])
			.where('group_key', 'not in', [...config.groups.keys(), '__none__'])
			.groupBy('group_key')
			.execute();
		for (const o of orphan)
			this.problems.push({
				message: `${o.n} membership${o.n === 1 ? '' : 's'} of removed group ${o.group_key} are kept but grant nothing`,
				hint: 'Add the group back to restore them',
				severity: 'warning'
			});
	}

	async reload(changedFiles: string[] = []): Promise<ConfigStatus> {
		const res = this.evaluate();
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
				void this.reload(files);
			}, 500);
		});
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
		await this.watcher?.close();
	}
}
