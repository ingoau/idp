// Backup → wipe → restore drill: everything that matters survives and secrets derived from
// the master key come out identical.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, SCHEMA_VERSION } from '../lib/server/db/index.ts';
import { decrypt, deriveClientSecret, encrypt, loadKeys } from '../lib/server/crypto.ts';
import { createSession, loadSession } from '../lib/server/auth/sessions.ts';
import { load } from '../lib/server/config/test-helpers.ts';
import type { Runtime } from '../lib/server/runtime.ts';
import { backup, defaultBackupPath, restore } from './backup.ts';

const NOENV = {} as NodeJS.ProcessEnv;
const config = load({ 'a.yaml': 'version: 1\nserver:\n  url: https://id.example\n' }).config;
const dirs: string[] = [];
const tmp = () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-drill-'));
	dirs.push(d);
	return d;
};
afterEach(() => {
	for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function open(dataDir: string) {
	const { db, sqlite } = openDb(path.join(dataDir, 'idp.db'));
	const keys = loadKeys(dataDir, NOENV);
	return { rt: { db, keys, config } as unknown as Runtime, close: () => sqlite.close() };
}

async function seed(dataDir: string) {
	const { rt, close } = open(dataDir);
	const id = 'u1';
	await rt.db
		.insertInto('users')
		.values({
			id,
			username: 'alice',
			name: 'Alice',
			email: 'alice@example.com',
			email_verified: 1,
			avatar: null,
			password_hash: '$argon2id$x',
			password_set_at: 1,
			created_at: 1,
			created_by: null,
			disabled_at: null,
			disabled_by: null,
			last_seen_at: null,
			enrol_required_since: null,
			grace_until: null,
			backup_prompt_dismissed: 0,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: 0
		})
		.execute();
	await rt.db
		.insertInto('passkeys')
		.values({
			id: 'cred-1',
			user_id: id,
			public_key: new Uint8Array([1, 2, 3, 4]),
			counter: 7,
			transports: '["internal"]',
			name: 'Laptop',
			aaguid: null,
			device_type: 'multiDevice',
			backed_up: 1,
			uv: 1,
			created_at: 1,
			last_used_at: null,
			rp_id: 'id.example'
		})
		.execute();
	await rt.db
		.insertInto('totp')
		.values({
			user_id: id,
			secret_enc: encrypt(rt.keys, 'JBSWY3DPEHPK3PXP'),
			created_at: 1,
			last_step: 0
		})
		.execute();
	await rt.db
		.insertInto('client_state')
		.values({
			client_key: 'wiki',
			generation: 3,
			prev_generation: null,
			prev_valid_until: null,
			issuer_seen: null,
			issuer_seen_at: null,
			last_login_at: null
		})
		.execute();
	const { token } = await createSession(rt, id, [{ m: 'passkey', at: Date.now() }], {
		ip: '127.0.0.1'
	});
	const secret = deriveClientSecret(rt.keys, 'wiki', 3);
	close();
	return { token, secret };
}

describe('backup and restore', () => {
	for (const format of ['drill.tar.gz', 'drill.tar', 'drill-dir']) {
		it(`round-trips through ${format}`, async () => {
			const live = tmp();
			const { token, secret } = await seed(live);
			const out = path.join(tmp(), format);
			const b = await backup(live, out, NOENV, 'test');
			expect(b.files.map((f) => f.name)).toEqual(['idp.db', 'master.key', 'backup.json']);

			// Wipe: the original data dir is gone.
			fs.rmSync(live, { recursive: true, force: true });
			const fresh = path.join(tmp(), 'data');
			const r = restore(out, fresh, { maxSchema: SCHEMA_VERSION, env: NOENV });
			expect(r).toMatchObject({
				files: ['idp.db', 'master.key'],
				schema: SCHEMA_VERSION,
				users: 1
			});

			const { rt, close } = open(fresh);
			try {
				const s = await loadSession(rt, token);
				expect(s?.user.username).toBe('alice');
				const pk = await rt.db.selectFrom('passkeys').selectAll().executeTakeFirstOrThrow();
				expect(pk).toMatchObject({ id: 'cred-1', counter: 7, rp_id: 'id.example' });
				expect([...pk.public_key]).toEqual([1, 2, 3, 4]);
				const t = await rt.db.selectFrom('totp').selectAll().executeTakeFirstOrThrow();
				expect(decrypt(rt.keys, t.secret_enc)).toBe('JBSWY3DPEHPK3PXP');
				const st = await rt.db.selectFrom('client_state').selectAll().executeTakeFirstOrThrow();
				expect(deriveClientSecret(rt.keys, 'wiki', st.generation)).toBe(secret);
			} finally {
				close();
			}
		});
	}

	it('refuses a data dir that isn’t empty unless forced', async () => {
		const live = tmp();
		await seed(live);
		const out = path.join(tmp(), 'b.tar.gz');
		await backup(live, out, NOENV);
		const other = tmp();
		fs.writeFileSync(path.join(other, 'idp.db'), 'old');
		fs.writeFileSync(path.join(other, 'idp.db-wal'), 'stale');
		expect(() => restore(out, other, { maxSchema: SCHEMA_VERSION, env: NOENV })).toThrow(
			/isn’t empty/
		);
		expect(fs.readFileSync(path.join(other, 'idp.db'), 'utf8')).toBe('old');
		restore(out, other, { force: true, maxSchema: SCHEMA_VERSION, env: NOENV });
		expect(fs.existsSync(path.join(other, 'idp.db-wal'))).toBe(false);
		const { rt, close } = open(other);
		expect(await rt.db.selectFrom('users').select('username').execute()).toEqual([
			{ username: 'alice' }
		]);
		close();
	});

	it('writes to <data dir>/backups by default, and restores from there into a fresh dir', async () => {
		const live = tmp();
		await seed(live);
		const out = defaultBackupPath(live);
		expect(path.dirname(out)).toBe(path.join(live, 'backups'));
		await backup(live, out, NOENV);
		expect(fs.existsSync(out)).toBe(true);
		// A data dir holding only backups/ counts as empty.
		const fresh = tmp();
		fs.mkdirSync(path.join(fresh, 'backups'));
		fs.copyFileSync(out, path.join(fresh, 'backups', 'b.tar.gz'));
		restore(path.join(fresh, 'backups', 'b.tar.gz'), fresh, {
			maxSchema: SCHEMA_VERSION,
			env: NOENV
		});
		expect(fs.existsSync(path.join(fresh, 'idp.db'))).toBe(true);
	});

	it('rejects a corrupt database and a newer schema without touching the data dir', async () => {
		const live = tmp();
		await seed(live);
		const dir = path.join(tmp(), 'b');
		await backup(live, dir, NOENV);
		const target = tmp();
		expect(() => restore(dir, target, { maxSchema: SCHEMA_VERSION - 1, env: NOENV })).toThrow(
			/newer idp/
		);
		expect(fs.readdirSync(target)).toEqual([]);
		const db = fs.readFileSync(path.join(dir, 'idp.db'));
		db.fill(0x41, 4096, 8192); // scribble over a page
		fs.writeFileSync(path.join(dir, 'idp.db'), db);
		expect(() => restore(dir, target, { maxSchema: SCHEMA_VERSION, env: NOENV })).toThrow();
		expect(fs.readdirSync(target)).toEqual([]);
	});
});
