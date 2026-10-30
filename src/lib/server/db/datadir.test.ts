import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from './index.ts';
import { prepareDataDir } from './datadir.ts';

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) {
		fs.chmodSync(d, 0o700);
		fs.rmSync(d, { recursive: true, force: true });
	}
});
const tmp = () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-datadir-'));
	dirs.push(d);
	return d;
};
const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe('data dir', () => {
	it('is created private, and the database files are 0600', () => {
		const root = tmp();
		const dir = path.join(root, 'data');
		const { sqlite } = openDb(path.join(dir, 'idp.db'));
		expect(mode(dir)).toBe(0o700);
		for (const f of ['idp.db', 'idp.db-wal', 'idp.db-shm'])
			if (fs.existsSync(path.join(dir, f))) expect(mode(path.join(dir, f))).toBe(0o600);
		sqlite.close();
	});

	it('tightens an existing loose dir and files', () => {
		const dir = tmp();
		fs.chmodSync(dir, 0o755);
		fs.writeFileSync(path.join(dir, 'master.key'), 'x', { mode: 0o644 });
		prepareDataDir(dir);
		expect(mode(dir)).toBe(0o700);
		expect(mode(path.join(dir, 'master.key'))).toBe(0o600);
	});

	it.skipIf(process.getuid?.() === 0)('explains an unwritable dir, with the chown to run', () => {
		const dir = tmp();
		fs.chmodSync(dir, 0o500);
		expect(() => openDb(path.join(dir, 'idp.db'))).toThrow(/can't write to[\s\S]*chown -R \d+:\d+/);
	});
});
