// `idp backup`: a consistent SQLite snapshot (online backup API, safe while idp runs)
// plus master.key when it lives in the data dir. Writes a directory or a .tar.gz.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';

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

export async function backup(dataDir: string, out: string, env = process.env, version = '0'): Promise<BackupResult> {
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
		const entries: { name: string; data: Buffer; mode?: number }[] = [{ name: 'idp.db', data: fs.readFileSync(snap) }];
		const keyFile = path.join(dataDir, 'master.key');
		let keyNote: string;
		if (env.IDP_MASTER_KEY_FILE) keyNote = `master key not included: it comes from IDP_MASTER_KEY_FILE (${env.IDP_MASTER_KEY_FILE}); back that up separately`;
		else if (env.IDP_MASTER_KEY) keyNote = 'master key not included: it comes from IDP_MASTER_KEY; keep a copy of that value';
		else if (fs.existsSync(keyFile)) {
			entries.push({ name: 'master.key', data: fs.readFileSync(keyFile) });
			keyNote = 'master.key included: keep this backup somewhere safe, it can decrypt everything';
		} else keyNote = 'no master.key found';
		const manifest = {
			idp: version,
			created: new Date().toISOString(),
			files: entries.map((e) => e.name),
			restore: 'Stop idp, copy these files into /data (replacing idp.db, removing idp.db-wal and idp.db-shm), start idp.'
		};
		entries.push({ name: 'backup.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), mode: 0o644 });

		if (out === '-') {
			process.stdout.write(zlib.gzipSync(tarball(entries)));
		} else if (/\.(tar\.gz|tgz)$/.test(out)) {
			fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
			fs.writeFileSync(out, zlib.gzipSync(tarball(entries)), { mode: 0o600 });
		} else if (/\.tar$/.test(out)) {
			fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
			fs.writeFileSync(out, tarball(entries), { mode: 0o600 });
		} else {
			if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} exists and isn’t empty`);
			fs.mkdirSync(out, { recursive: true, mode: 0o700 });
			for (const e of entries) fs.writeFileSync(path.join(out, e.name), e.data, { mode: e.mode ?? 0o600 });
		}
		return { out, files: entries.map((e) => ({ name: e.name, size: e.data.length })), keyNote };
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}
