// Comment-preserving edits to config files, for writable mode, the CLI and the wizard.
// Changes to an existing item go into the file that defines it; new items go to ui.yaml.
import fs from 'node:fs';
import path from 'node:path';
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from 'yaml';
import { loadRaw, type Problem } from './load.ts';
import { levelIndex, resolveConfig, type Config } from './resolve.ts';

export class ConfigWriteError extends Error {
	problems: Problem[];
	constructor(message: string, problems: Problem[] = []) {
		super(message);
		this.problems = problems;
	}
}

export interface PendingWrite {
	abs: string;
	rel: string;
	before: string | null;
	after: string;
}

function readDoc(abs: string): { doc: Document; text: string | null } {
	const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
	const doc = parseDocument(text ?? 'version: 1\n');
	return { doc, text };
}

function ensureFlowSeq(doc: Document, p: string[]): YAMLSeq {
	let node = doc.getIn(p, true);
	if (!isSeq(node)) {
		const seq = new YAMLSeq();
		seq.flow = true;
		doc.setIn(p, seq);
		node = seq;
	}
	return node as YAMLSeq;
}

export function definingFile(config: Config, id: string): string | undefined {
	return config.sources.get(id)?.file;
}

/** Prepare an edit to the file defining `id` (e.g. `clients.immich`), or ui.yaml for new items. */
export function prepareEdit(
	config: Config,
	id: string,
	edit: (doc: Document) => void
): PendingWrite {
	const rel = definingFile(config, id) ?? 'ui.yaml';
	const abs = path.join(config.dir, rel);
	const { doc, text } = readDoc(abs);
	if (!doc.has('version')) doc.set('version', 1);
	edit(doc);
	return {
		abs,
		rel,
		before: text,
		after: doc.toString({ lineWidth: 0, flowCollectionPadding: false })
	};
}

export function addRedirectUriEdit(config: Config, clientKey: string, uri: string): PendingWrite {
	return prepareEdit(config, `clients.${clientKey}`, (doc) => {
		const seq = ensureFlowSeq(doc, ['clients', clientKey, 'redirect_uris']);
		if (!seq.items.some((i) => String((i as { value?: unknown }).value ?? i) === uri))
			seq.add(doc.createNode(uri));
	});
}

export function setValueEdit(
	config: Config,
	id: string,
	p: string[],
	value: unknown
): PendingWrite {
	return prepareEdit(config, id, (doc) => {
		if (value === undefined) doc.deleteIn(p);
		else if (!assignInPlace(doc, doc.getIn(p, true), value)) {
			const old = doc.getIn(p, true) as Commented | undefined;
			const node = doc.createNode(value) as Commented & { flow?: boolean };
			// Keep the comments and the flow/block style of what was there.
			if (old && typeof old === 'object') {
				node.comment ??= old.comment;
				node.commentBefore ??= old.commentBefore;
				if ('flow' in old && old.flow !== undefined) node.flow = old.flow as boolean;
			}
			doc.setIn(p, node);
		}
	});
}

interface Commented {
	comment?: string | null;
	commentBefore?: string | null;
}

const isPlain = (v: unknown) => v === null || typeof v !== 'object';

/**
 * Change an existing node to `value` without replacing it, so trailing comments, comments on
 * kept list items and flow style survive. Returns false when it can't (a different shape).
 */
function assignInPlace(doc: Document, node: unknown, value: unknown): boolean {
	if (isScalar(node) && isPlain(value)) {
		node.value = value;
		return true;
	}
	if (isSeq(node) && Array.isArray(value) && value.every(isPlain)) {
		const unused = [...node.items];
		node.items = value.map((v) => {
			const i = unused.findIndex((it) => isScalar(it) && it.value === v);
			if (i >= 0) return unused.splice(i, 1)[0];
			return doc.createNode(v);
		});
		return true;
	}
	if (isMap(node) && value && typeof value === 'object' && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		for (const pair of [...node.items]) {
			const k = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
			if (!(k in obj) || obj[k] === undefined) node.delete(pair.key);
		}
		for (const [k, v] of Object.entries(obj)) {
			if (v === undefined) continue;
			const cur = node.get(k, true);
			if (cur === undefined || !assignInPlace(doc, cur, v)) node.set(k, doc.createNode(v));
		}
		return true;
	}
	return false;
}

export function addItemEdit(
	config: Config,
	section: string,
	key: string,
	value: unknown
): PendingWrite {
	if (config.sources.has(`${section}.${key}`))
		throw new ConfigWriteError(`${section}.${key} already exists`);
	return prepareEdit(config, `${section}.${key}`, (doc) => {
		if (!isMap(doc.get(section, true))) doc.set(section, new YAMLMap());
		doc.setIn([section, key], doc.createNode(value));
	});
}

export interface Guard {
	/** Admin making the change: their admin access must survive it. */
	actorGroups?: string[];
}

/** Validate the whole config as it would be after the writes; throw if it would break. */
export function checkWrites(config: Config, writes: PendingWrite[], guard: Guard = {}): Config {
	const overrides = new Map(writes.map((w) => [w.abs, w.after]));
	const raw = loadRaw(config.dir, overrides);
	const { config: next, problems } = resolveConfig(raw, { devUrl: config.url });
	next.dir = config.dir;
	const all = [...raw.problems, ...problems];
	const errors = all.filter((p) => p.severity === 'error');
	if (errors.length) throw new ConfigWriteError('That change would break the config', errors);
	const admins = [...next.groups.values()].filter((g) => g.isAdmin).map((g) => g.key);
	if (!admins.length) throw new ConfigWriteError('That change would leave no admin group');
	if (guard.actorGroups && !guard.actorGroups.some((g) => admins.includes(g)))
		throw new ConfigWriteError('That change would remove your own admin access');
	// Floors: from the UI, admin access can't drop to a single password, and sensitive actions
	// can't ask for less than opening the admin UI does. (By hand these are warnings.)
	if (next.admin.level === 'basic' && config.admin.level !== 'basic')
		throw new ConfigWriteError('That change would let a single password open the admin UI', [
			{ path: 'admin.level', message: 'admin.level must stay mfa or strong', severity: 'error' }
		]);
	if (levelIndex(next.admin.sensitiveLevel) < levelIndex(next.admin.level))
		throw new ConfigWriteError(
			'Sensitive admin actions would ask for less than opening the admin UI',
			[
				{
					path: 'admin.sensitive_level',
					message: 'admin.sensitive_level must be at least admin.level',
					severity: 'error'
				}
			]
		);
	return next;
}

/** Write files atomically (temp file + rename). The watcher picks the change up. */
export function commitWrites(writes: PendingWrite[]) {
	for (const w of writes) {
		fs.mkdirSync(path.dirname(w.abs), { recursive: true });
		const tmp = path.join(path.dirname(w.abs), `.${path.basename(w.abs)}.${process.pid}.tmp`);
		fs.writeFileSync(tmp, w.after);
		fs.renameSync(tmp, w.abs);
	}
}

/** Text an admin can paste when config is read-only. */
export function redirectSnippet(clientKey: string, uris: string[]): string {
	return `clients:\n  ${clientKey}:\n    redirect_uris:\n${uris.map((u) => `      - ${u}`).join('\n')}\n`;
}
