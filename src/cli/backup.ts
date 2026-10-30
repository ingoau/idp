// `idp backup`: a consistent SQLite snapshot (online backup API, safe while idp runs)
// plus master.key when it lives in the data dir. Writes a directory or a .tar.gz.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';

/** Where `idp backup` writes when no --out is given: <data dir>/backups. */
export const BACKUPS_DIR = 'backups';

export function defaultBackupPath(dataDir: string, now = new Date()): string {
	const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
	return path.join(dataDir, BACKUPS_DIR, `idp-backup-${stamp}.tar.gz`);
}

export interface BackupResult {
	out: string;
	files: { name: string; size: number }[];
	keyNote: string;
}

// Minimal ustar writer: regular files only, which is all a backup needs.
function tarHeader(name: string, size: number, mode: number, mtime: number): Buffer {
	const h = Buffer.alloc(512);
	const put = (s: string, off: number, len: number) => h.write(s, off, len, 'utf8');
	const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, '0') + '\0';
	if (Buffer.byteLength(name) > 100) throw new Error(`file name too long for tar: ${name}`);
	put(name, 0, 100);
	put(oct(mode, 8), 100, 8);
	put(oct(0, 8), 108, 8);
	put(oct(0, 8), 116, 8);
	put(oct(size, 12), 124, 12);
	put(oct(Math.floor(mtime / 1000), 12), 136, 12);
	put('        ', 148, 8); // checksum placeholder
	put('0', 156, 1);
	put('ustar\0', 257, 6);
	put('00', 263, 2);
	let sum = 0;
	for (const b of h) sum += b;
	put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
	return h;
}

export function tarball(entries: { name: string; data: Buffer; mode?: number }[]): Buffer {
	const parts: Buffer[] = [];
	const now = Date.now();
	for (const e of entries) {
		parts.push(tarHeader(e.name, e.data.length, e.mode ?? 0o600, now), e.data);
		const pad = (512 - (e.data.length % 512)) % 512;
		if (pad) parts.push(Buffer.alloc(pad));
	}
	parts.push(Buffer.alloc(1024));
	return Buffer.concat(parts);
}

/** Read a tarball back (used by tests and `--verify`). */
export function untar(buf: Buffer): { name: string; data: Buffer }[] {
	const out: { name: string; data: Buffer }[] = [];
	let off = 0;
	while (off + 512 <= buf.length) {
		const h = buf.subarray(off, off + 512);
		if (h.every((b) => b === 0)) break;
		const name = h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
		const size = parseInt(h.toString('utf8', 124, 136).replace(/\0.*$/s, '').trim(), 8);
		out.push({ name, data: Buffer.from(buf.subarray(off + 512, off + 512 + size)) });
		off += 512 + Math.ceil(size / 512) * 512;
	}
	return out;
}

export async function backup(
	dataDir: string,
	out: string,
	env = process.env,
	version = '0'
): Promise<BackupResult> {
	const dbFile = path.join(dataDir, 'idp.db');
	if (!fs.existsSync(dbFile)) throw new Error(`No database at ${dbFile}. Is IDP_DATA_DIR right?`);
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-backup-'));
	try {
		const snap = path.join(tmpDir, 'idp.db');
		const src = new Database(dbFile, { fileMustExist: true });
		try {
			await src.backup(snap);
		} finally {
			src.close();
		}
		const entries: { name: string; data: Buffer; mode?: number }[] = [
			{ name: 'idp.db', data: fs.readFileSync(snap) }
		];
		const keyFile = path.join(dataDir, 'master.key');
		let keyNote: string;
		if (env.IDP_MASTER_KEY_FILE)
			keyNote = `master key not included: it comes from IDP_MASTER_KEY_FILE (${env.IDP_MASTER_KEY_FILE}); back that up separately`;
		else if (env.IDP_MASTER_KEY)
			keyNote = 'master key not included: it comes from IDP_MASTER_KEY; keep a copy of that value';
		else if (fs.existsSync(keyFile)) {
			entries.push({ name: 'master.key', data: fs.readFileSync(keyFile) });
			keyNote = 'master.key included: keep this backup somewhere safe, it can decrypt everything';
		} else keyNote = 'no master.key found';
		const manifest = {
			idp: version,
			created: new Date().toISOString(),
			files: entries.map((e) => e.name),
			restore:
				'Stop idp, run `idp restore <this backup>` (add --force to replace an existing data dir), start idp.'
		};
		entries.push({
			name: 'backup.json',
			data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
			mode: 0o644
		});

		if (out === '-') {
			process.stdout.write(zlib.gzipSync(tarball(entries)));
		} else if (/\.(tar\.gz|tgz)$/.test(out)) {
			fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
			fs.writeFileSync(out, zlib.gzipSync(tarball(entries)), { mode: 0o600 });
		} else if (/\.tar$/.test(out)) {
			fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
			fs.writeFileSync(out, tarball(entries), { mode: 0o600 });
		} else {
			if (fs.existsSync(out) && fs.readdirSync(out).length)
				throw new Error(`${out} exists and isn’t empty`);
			fs.mkdirSync(out, { recursive: true, mode: 0o700 });
			for (const e of entries)
				fs.writeFileSync(path.join(out, e.name), e.data, { mode: e.mode ?? 0o600 });
		}
		return { out, files: entries.map((e) => ({ name: e.name, size: e.data.length })), keyNote };
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

export interface RestoreResult {
	dataDir: string;
	files: string[];
	schema: number;
	users: number;
	keyNote: string;
}

/** Read a backup made by `backup()`: a .tar.gz/.tgz, a .tar, or a directory. */
export function readBackup(src: string): { name: string; data: Buffer }[] {
	if (!fs.existsSync(src)) throw new Error(`${src} doesn’t exist`);
	if (fs.statSync(src).isDirectory()) {
		return fs
			.readdirSync(src)
			.filter((n) => fs.statSync(path.join(src, n)).isFile())
			.map((name) => ({ name, data: fs.readFileSync(path.join(src, name)) }));
	}
	let buf = fs.readFileSync(src);
	if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
	return untar(buf);
}

/** SQLite integrity check plus a schema this build knows; leaves the file in rollback-journal mode. */
function checkSnapshot(file: string, maxSchema: number): { schema: number; users: number } {
	const db = new Database(file, { fileMustExist: true });
	try {
		const res = db.pragma('integrity_check', { simple: true });
		if (res !== 'ok')
			throw new Error(`The backup’s database failed SQLite’s integrity check: ${String(res)}`);
		const schema = db.pragma('user_version', { simple: true }) as number;
		if (schema > maxSchema)
			throw new Error(
				`The backup comes from a newer idp (schema ${schema}, this one knows ${maxSchema}). Restore it with that version or newer.`
			);
		const users = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;
		db.pragma('journal_mode = DELETE');
		return { schema, users };
	} finally {
		db.close();
	}
}

/**
 * Whether another connection (a running idp) has the database open: an exclusive lock can't be
 * taken while it does, and deleting its -wal/-shm under it would corrupt it.
 */
export function dbInUse(file: string): boolean {
	if (!fs.existsSync(file)) return false;
	const db = new Database(file, { timeout: 0 });
	try {
		db.pragma('locking_mode = EXCLUSIVE');
		db.exec('BEGIN EXCLUSIVE');
		db.exec('COMMIT');
		return false;
	} catch (e) {
		if (
			(e as { code?: string }).code === 'SQLITE_BUSY' ||
			(e as { code?: string }).code === 'SQLITE_LOCKED'
		)
			return true;
		return false; // unreadable (corrupt, not a database): nothing is using it
	} finally {
		db.close();
	}
}

/**
 * `idp restore`: put a backup into a data dir. Refuses a data dir that already has files
 * unless `force`; checks the database (SQLite integrity check, known schema version) before
 * anything in the data dir is touched. idp must not be running on that data dir.
 */
export function restore(
	src: string,
	dataDir: string,
	opts: { force?: boolean; maxSchema: number; env?: NodeJS.ProcessEnv }
): RestoreResult {
	const env = opts.env ?? process.env;
	const entries = readBackup(src);
	const db = entries.find((e) => e.name === 'idp.db');
	if (!db) throw new Error(`${src} has no idp.db; is it an idp backup?`);
	const key = entries.find((e) => e.name === 'master.key');
	// backups/ is where `idp backup` puts them by default; it doesn't count as data.
	const present = fs.existsSync(dataDir)
		? fs.readdirSync(dataDir).filter((n) => n !== BACKUPS_DIR)
		: [];
	if (present.length && !opts.force)
		throw new Error(
			`${dataDir} isn’t empty. Stop idp and pass --force to replace its database${key ? ' and master.key' : ''}.`
		);

	if (dbInUse(path.join(dataDir, 'idp.db')))
		throw new Error(
			`${path.join(dataDir, 'idp.db')} is in use (is idp still running?). Stop it, then restore.`
		);

	// Check the snapshot in a scratch copy first, so a bad backup leaves the data dir alone.
	fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const tmp = path.join(dataDir, `.idp-restore-${process.pid}.db`);
	let checked: { schema: number; users: number };
	try {
		fs.writeFileSync(tmp, db.data, { mode: 0o600 });
		checked = checkSnapshot(tmp, opts.maxSchema);
		for (const f of ['idp.db-wal', 'idp.db-shm', 'idp.db-journal'])
			fs.rmSync(path.join(dataDir, f), { force: true });
		fs.renameSync(tmp, path.join(dataDir, 'idp.db'));
	} finally {
		fs.rmSync(tmp, { force: true });
	}

	const files = ['idp.db'];
	let keyNote: string;
	if (key) {
		fs.writeFileSync(path.join(dataDir, 'master.key'), key.data, { mode: 0o600 });
		files.push('master.key');
		keyNote =
			env.IDP_MASTER_KEY_FILE || env.IDP_MASTER_KEY
				? 'master.key restored, but IDP_MASTER_KEY(_FILE) is set and wins: make sure it holds the same key'
				: 'master.key restored';
	} else if (env.IDP_MASTER_KEY_FILE || env.IDP_MASTER_KEY)
		keyNote =
			'the backup has no master.key; idp will use IDP_MASTER_KEY(_FILE), which must be the key the backup was made with';
	else if (fs.existsSync(path.join(dataDir, 'master.key')))
		keyNote =
			'the backup has no master.key; keeping the one already in the data dir (it must be the key the backup was made with)';
	else
		keyNote =
			'the backup has no master.key: set IDP_MASTER_KEY_FILE to the original key before starting idp, or secrets and sessions won’t decrypt';
	return { dataDir, files, ...checked, keyNote };
}
