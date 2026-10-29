// `idp config migrate`: rewrite config files written for an older schema version, in place,
// with the yaml Document API so comments and layout survive. Each step takes a document at
// version N to N+1. v1 is the first version, so there are no steps yet; the plumbing is
// here (and unit-tested with a made-up step) for when v2 arrives.
import fs from 'node:fs';
import { isScalar, parseDocument, type Document } from 'yaml';
import { listConfigFiles } from '../lib/server/config/load.ts';

export const CURRENT_VERSION = 1;

export interface MigrationStep {
	/** Version this step migrates from (to `from + 1`). */
	from: number;
	describe: string;
	run(doc: Document): void;
}

/** Shipped steps, ordered by `from`. */
export const STEPS: MigrationStep[] = [];

export interface FileMigration {
	file: string;
	from: number;
	to: number;
	applied: string[];
	before: string;
	after: string;
	error?: string;
}

export function versionOf(doc: Document): number | null {
	const v = doc.get('version', true);
	const n = isScalar(v) ? Number(v.value) : NaN;
	return Number.isInteger(n) ? n : null;
}

/** Migrate one file's text. Returns null when it is already current. */
export function migrateText(
	text: string,
	opts: { current?: number; steps?: MigrationStep[] } = {}
): Omit<FileMigration, 'file'> | null {
	const current = opts.current ?? CURRENT_VERSION;
	const steps = opts.steps ?? STEPS;
	const doc = parseDocument(text, { keepSourceTokens: true });
	if (doc.errors.length)
		return {
			from: NaN,
			to: NaN,
			applied: [],
			before: text,
			after: text,
			error: doc.errors[0].message.split('\n')[0]
		};
	const from = versionOf(doc);
	if (from === null)
		return {
			from: NaN,
			to: NaN,
			applied: [],
			before: text,
			after: text,
			error: 'no `version:` line; add `version: 1` at the top'
		};
	if (from === current) return null;
	if (from > current)
		return {
			from,
			to: from,
			applied: [],
			before: text,
			after: text,
			error: `version ${from} is newer than this idp understands (${current}); upgrade idp`
		};
	const applied: string[] = [];
	let v = from;
	while (v < current) {
		const step = steps.find((s) => s.from === v);
		if (!step)
			return {
				from,
				to: v,
				applied,
				before: text,
				after: text,
				error: `no migration from version ${v}`
			};
		step.run(doc);
		applied.push(step.describe);
		v++;
	}
	doc.set('version', v);
	return { from, to: v, applied, before: text, after: doc.toString({ lineWidth: 0 }) };
}

export function migrateDir(
	dir: string,
	opts: { dryRun?: boolean; current?: number; steps?: MigrationStep[] } = {}
): FileMigration[] {
	const out: FileMigration[] = [];
	for (const abs of listConfigFiles(dir)) {
		const text = fs.readFileSync(abs, 'utf8');
		const r = migrateText(text, opts);
		if (!r) continue;
		out.push({ file: abs, ...r });
		if (!opts.dryRun && !r.error && r.after !== r.before) {
			const tmp = `${abs}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, r.after);
			fs.renameSync(tmp, abs);
		}
	}
	return out;
}
