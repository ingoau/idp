// Test helpers: write a config.d into a temp dir and load it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRaw } from './load.ts';
import { resolveConfig } from './resolve.ts';

export function tmpConfig(files: Record<string, string>): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-cfg-'));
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
