// Loads config.d: every *.yaml / *.yml file below the directory, merged into one config.
// Each problem carries a file and line so the admin UI and CLI can point at it.
import fs from 'node:fs';
import path from 'node:path';
import { isMap, isScalar, LineCounter, parseDocument, type Document } from 'yaml';
import type { z } from 'zod';
import { fileSchema, MAP_SECTIONS, OBJECT_SECTIONS, type FileConfig } from './schema.ts';
import { closest } from '../util/text.ts';
import { CURRENT_VERSION, migrateText, STEPS, type MigrationStep } from './migrate.ts';

export interface MigrationOpts {
	current?: number;
	steps?: MigrationStep[];
}

export interface Source {
	file: string; // relative to the config dir
	line: number;
}

export interface Problem {
	file?: string;
	line?: number;
	path?: string;
	message: string;
	hint?: string;
	severity: 'error' | 'warning';
}

export interface LoadedFile {
	rel: string;
	abs: string;
	text: string;
	doc: Document;
	lc: LineCounter;
	data?: FileConfig;
}

export interface RawConfig {
	dir: string;
	files: LoadedFile[];
	/** The merged config (only meaningful when there are no errors). */
	merged: Omit<FileConfig, 'version' | '$schema'>;
	/** Where each item was defined: `clients.immich` → file + line. */
	sources: Map<string, Source>;
	problems: Problem[];
}

const IGNORED = [/^\./, /~$/, /\.swp$/, /\.swx$/, /\.tmp$/, /^4913$/, /^#.*#$/];

export function listConfigFiles(dir: string): string[] {
	const out: string[] = [];
	if (!fs.existsSync(dir)) return out;
	const walk = (d: string) => {
		for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
			if (IGNORED.some((re) => re.test(ent.name))) continue;
			const p = path.join(d, ent.name);
			if (ent.isDirectory()) walk(p);
			else if (/\.ya?ml$/.test(ent.name)) out.push(p);
		}
	};
	walk(dir);
	return out.sort();
}

export function lineOf(file: LoadedFile, p: (string | number)[]): number {
	let node: unknown = file.doc.contents;
	let last = node;
	for (const seg of p) {
		if (
			!node ||
			typeof node !== 'object' ||
			!('getIn' in (node as object) || 'items' in (node as object))
		)
			break;
		const coll = node as { get?: (k: unknown, keep: boolean) => unknown; items?: unknown[] };
		let next: unknown;
		if (typeof seg === 'number' && Array.isArray(coll.items)) next = coll.items[seg];
		else if (isMap(node)) {
			const pair = node.items.find(
				(it) => isScalar(it.key) && String(it.key.value) === String(seg)
			);
			next = pair?.value ?? pair?.key;
			if (pair && !pair.value) next = pair.key;
		}
		if (next === undefined) break;
		last = next;
		node = next;
	}
	const range = (last as { range?: [number, number, number] } | null)?.range;
	return range ? file.lc.linePos(range[0]).line : 1;
}

function keyLine(file: LoadedFile, p: string[]): number {
	// Line of the key itself (`immich:`) rather than its value.
	const parent = p.slice(0, -1);
	let node: unknown = file.doc.contents;
	for (const seg of parent) {
		if (!isMap(node)) return lineOf(file, p);
		node = node.items.find((it) => isScalar(it.key) && String(it.key.value) === seg)?.value;
	}
	if (!isMap(node)) return lineOf(file, p);
	const pair = node.items.find(
		(it) => isScalar(it.key) && String(it.key.value) === p[p.length - 1]
	);
	const r = (pair?.key as { range?: [number, number, number] } | undefined)?.range;
	return r ? file.lc.linePos(r[0]).line : lineOf(file, p);
}

function zodProblems(file: LoadedFile, err: z.ZodError): Problem[] {
	return err.issues.map((iss) => {
		const p = iss.path.map((x) => (typeof x === 'symbol' ? String(x) : x));
		let message = iss.message;
		let hint: string | undefined;
		const value = p.length ? file.doc.getIn(p) : undefined;
		if (p.length === 1 && p[0] === 'version') {
			const v = typeof value === 'number' ? value : Number(value);
			message =
				value === undefined
					? 'Every file starts with `version: 1`'
					: Number.isInteger(v) && v > CURRENT_VERSION
						? `version ${v} is newer than this idp understands (${CURRENT_VERSION}); upgrade idp`
						: `version must be ${CURRENT_VERSION}`;
			hint = value === undefined ? 'Add `version: 1` as the first line' : undefined;
		} else if (iss.code === 'invalid_value' && 'values' in iss) {
			const options = (iss.values as unknown[]).map(String);
			const guess = typeof value === 'string' ? closest(value, options) : undefined;
			if (guess) hint = `Did you mean ${guess}?`;
			else hint = `Use one of ${options.join(', ')}.`;
			if (!message.includes("isn't")) message = `"${String(value)}" isn't allowed here`;
		} else if (iss.code === 'unrecognized_keys') {
			const keys = (iss as { keys: string[] }).keys;
			message = `Unknown key${keys.length > 1 ? 's' : ''}: ${keys.join(', ')}`;
		} else if (iss.code === 'invalid_union') {
			message = `${p.join('.') || 'value'} doesn't match any allowed form`;
		} else if (iss.code === 'invalid_type' && value === undefined) {
			message = `${p[p.length - 1]} is required`;
		}
		return {
			file: file.rel,
			line: lineOf(file, p),
			path: p.join('.'),
			message,
			hint,
			severity: 'error' as const
		};
	});
}

export function parseFile(
	dir: string,
	abs: string,
	text?: string,
	migrations: MigrationOpts = {}
): { file: LoadedFile; problems: Problem[] } {
	const rel = path.relative(dir, abs);
	text ??= fs.readFileSync(abs, 'utf8');
	let lc = new LineCounter();
	let doc = parseDocument(text, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
	const problems: Problem[] = [];
	// An older schema version is migrated in memory, with a warning to rewrite the file.
	const current = migrations.current ?? CURRENT_VERSION;
	const v = doc.errors.length ? undefined : doc.get('version');
	if (typeof v === 'number' && Number.isInteger(v) && v < current) {
		const m = migrateText(text, { current, steps: migrations.steps ?? STEPS });
		if (m && !m.error) {
			lc = new LineCounter();
			doc = parseDocument(m.after, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
			problems.push({
				file: rel,
				line: 1,
				path: 'version',
				message: `${rel} is written for version ${v}; read as version ${m.to}`,
				hint: 'Run `idp config migrate` to update the file',
				severity: 'warning'
			});
		} else if (m?.error)
			problems.push({ file: rel, line: 1, path: 'version', message: m.error, severity: 'error' });
	}
	const file: LoadedFile = { rel, abs, text, doc, lc };
	for (const e of doc.errors) {
		problems.push({
			file: rel,
			line: e.linePos?.[0]?.line ?? 1,
			message: e.message.split('\n')[0],
			severity: 'error'
		});
	}
	if (problems.some((p) => p.severity === 'error')) return { file, problems };
	const js = doc.toJS() ?? {};
	if (typeof js !== 'object' || Array.isArray(js)) {
		problems.push({
			file: rel,
			line: 1,
			message: 'A config file must be a map of keys',
			severity: 'error'
		});
		return { file, problems };
	}
	const res = fileSchema.safeParse(js);
	if (!res.success) problems.push(...zodProblems(file, res.error));
	else file.data = res.data;
	return { file, problems };
}

/** Read and merge every file. Pure: no side effects beyond reading. */
export function loadRaw(
	dir: string,
	overrides?: Map<string, string>,
	migrations?: MigrationOpts,
	/** false: read only the overrides (the last good snapshot), not the directory. */
	listDir = true
): RawConfig {
	const problems: Problem[] = [];
	const files: LoadedFile[] = [];
	const paths = new Set(listDir ? listConfigFiles(dir) : []);
	for (const p of overrides?.keys() ?? []) paths.add(p);
	for (const abs of [...paths].sort()) {
		const r = parseFile(dir, abs, overrides?.get(abs), migrations);
		files.push(r.file);
		problems.push(...r.problems);
	}
	const merged: Record<string, unknown> = {};
	const sources = new Map<string, Source>();
	const where = (s: Source) => `${s.file}:${s.line}`;

	for (const file of files) {
		const data = file.data;
		if (!data) continue;
		for (const section of MAP_SECTIONS) {
			const m = data[section] as Record<string, unknown> | undefined;
			if (!m) continue;
			const target = (merged[section] ??= {}) as Record<string, unknown>;
			for (const [k, v] of Object.entries(m)) {
				const src = { file: file.rel, line: keyLine(file, [section, k]) };
				const id = `${section}.${k}`;
				const prev = sources.get(id);
				if (prev) {
					problems.push({
						file: file.rel,
						line: src.line,
						path: id,
						message: `${id} is defined twice: ${where(prev)} and ${where(src)}`,
						severity: 'error'
					});
					continue;
				}
				sources.set(id, src);
				target[k] = v;
			}
		}
		for (const section of OBJECT_SECTIONS) {
			const o = data[section] as Record<string, unknown> | undefined;
			if (!o) continue;
			const target = (merged[section] ??= {}) as Record<string, unknown>;
			for (const [k, v] of Object.entries(o)) {
				const id = `${section}.${k}`;
				const src = { file: file.rel, line: keyLine(file, [section, k]) };
				const prev = sources.get(id);
				if (prev) {
					problems.push({
						file: file.rel,
						line: src.line,
						path: id,
						message: `${id} is set twice: ${where(prev)} and ${where(src)}`,
						severity: 'error'
					});
					continue;
				}
				sources.set(id, src);
				target[k] = v;
			}
			if (!sources.has(section))
				sources.set(section, { file: file.rel, line: keyLine(file, [section]) });
		}
		if (data.forward_auth) {
			const fa = data.forward_auth;
			const target = (merged.forward_auth ??= { domains: [], rules: [] }) as {
				domains: unknown[];
				rules: unknown[];
			};
			const rules = Array.isArray(fa) ? fa : (fa.rules ?? []);
			const base = Array.isArray(fa) ? ['forward_auth'] : ['forward_auth', 'rules'];
			rules.forEach((r, i) => {
				const id = `forward_auth.${r.host}`;
				const src = { file: file.rel, line: lineOf(file, [...base, i]) };
				const prev = sources.get(id);
				if (prev) {
					problems.push({
						file: file.rel,
						line: src.line,
						path: id,
						message: `Forward auth for ${r.host} is defined twice: ${where(prev)} and ${where(src)}`,
						severity: 'error'
					});
					return;
				}
				sources.set(id, src);
				target.rules.push(r);
			});
			if (!Array.isArray(fa) && fa.domains)
				fa.domains.forEach((d, i) => {
					const name = d.domain.replace(/^\./, '');
					const id = `forward_auth.domains.${name}`;
					const src = { file: file.rel, line: lineOf(file, ['forward_auth', 'domains', i]) };
					const prev = sources.get(id);
					if (prev) {
						problems.push({
							file: file.rel,
							line: src.line,
							path: id,
							message: `Forward auth domain ${name} is listed twice: ${where(prev)} and ${where(src)}`,
							severity: 'error'
						});
						return;
					}
					sources.set(id, src);
					target.domains.push(d);
				});
		}
	}
	return { dir, files, merged: merged as RawConfig['merged'], sources, problems };
}
