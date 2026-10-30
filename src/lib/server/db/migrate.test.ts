import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from './index.ts';

describe('migrate', () => {
	it('applies every migration to a fresh database', () => {
		const db = new Database(':memory:');
		expect(migrate(db)).toBeGreaterThan(0);
		expect(migrate(db)).toBe(0);
	});

	it('refuses a database from a newer version', () => {
		const db = new Database(':memory:');
		migrate(db);
		const v = db.pragma('user_version', { simple: true }) as number;
		db.pragma(`user_version = ${v + 1}`);
		expect(() => migrate(db)).toThrow(/newer version of idp/);
	});
});
