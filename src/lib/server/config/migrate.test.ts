// `idp config migrate` plumbing, exercised with a made-up v1 → v2 step.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isMap } from 'yaml';
import {
	migrateDir,
	migrateText,
	STEPS,
	CURRENT_VERSION,
	type MigrationStep
} from '../../../cli/config-migrate.ts';
import { tmpConfig } from './test-helpers.ts';

const renameServer: MigrationStep = {
	from: 1,
	describe: 'server: → host:',
	run(doc) {
		const m = doc.contents;
		if (!isMap(m)) return;
		const pair = m.items.find((p) => (p.key as { value?: unknown })?.value === 'server');
		if (pair) (pair.key as { value: string }).value = 'host';
	}
};
const V1 = `# yaml-language-server: $schema=https://id.example/schema/v1.json
version: 1
# where idp lives
server:
  url: https://id.example # public
`;

describe('config migrate', () => {
	it('has nothing to do for current files', () => {
		expect(CURRENT_VERSION).toBe(1);
		expect(STEPS).toEqual([]);
		expect(migrateText(V1)).toBeNull();
	});

	it('applies steps in order, bumps the version and keeps comments', () => {
		const r = migrateText(V1, { current: 2, steps: [renameServer] })!;
		expect(r.error).toBeUndefined();
		expect(r).toMatchObject({ from: 1, to: 2, applied: ['server: → host:'] });
		expect(r.after).toBe(V1.replace('version: 1', 'version: 2').replace(/^server:/m, 'host:'));
	});

	it('reports files it cannot migrate', () => {
		expect(migrateText('version: 3\n', { current: 2, steps: [renameServer] })?.error).toMatch(
			/newer/
		);
		expect(migrateText('version: 0\n', { current: 2, steps: [renameServer] })?.error).toMatch(
			/no migration from version 0/
		);
		expect(migrateText('foo: 1\n')?.error).toMatch(/version/);
	});

	it('rewrites files in place, or not at all with --dry-run', () => {
		const dir = tmpConfig({ 'a.yaml': V1, 'sub/b.yaml': V1 });
		const dry = migrateDir(dir, { dryRun: true, current: 2, steps: [renameServer] });
		expect(dry).toHaveLength(2);
		expect(fs.readFileSync(path.join(dir, 'a.yaml'), 'utf8')).toBe(V1);
		migrateDir(dir, { current: 2, steps: [renameServer] });
		expect(fs.readFileSync(path.join(dir, 'sub/b.yaml'), 'utf8')).toContain(
			'host:\n  url: https://id.example # public'
		);
		expect(migrateDir(dir, { current: 2, steps: [renameServer] })).toEqual([]);
	});
});
