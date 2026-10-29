// Comment-preserving edits to config files, for writable mode, the CLI and the wizard.
// Changes to an existing item go into the file that defines it; new items go to ui.yaml.
import fs from 'node:fs';
import path from 'node:path';
import { isMap, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from 'yaml';
import { loadRaw, type Problem } from './load.ts';
import { resolveConfig, type Config } from './resolve.ts';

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
		else doc.setIn(p, doc.createNode(value));
	});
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
