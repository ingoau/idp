// Test helpers: write a config.d into a temp dir and load it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { loadRaw } from './load.ts';
import { resolveConfig } from './resolve.ts';

const made: string[] = [];
// Imported only from test files: the dirs go when the importing file's tests are done.
afterAll(() => {
	for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

export function tmpConfig(files: Record<string, string>): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-cfg-'));
	made.push(dir);
	for (const [rel, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), text.replace(/^\n/, ''));
	}
	return dir;
}

export function load(files: Record<string, string>) {
	const dir = tmpConfig(files);
	const raw = loadRaw(dir);
	const { config, problems } = resolveConfig(raw, { devUrl: 'http://localhost:5173' });
	config.dir = dir;
	return { dir, raw, config, problems: [...raw.problems, ...problems] };
}

export const ADMINS = `
version: 1
groups:
  admins:
    permissions: [admin]
`;
