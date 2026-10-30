// The data dir holds the database and the master key: make sure we can write it before SQLite
// fails with SQLITE_CANTOPEN, and keep it private (0700 dir, 0600 files).
import fs from 'node:fs';
import path from 'node:path';

/** A startup problem with a message meant for people; printed without a stack trace. */
export class StartupError extends Error {
	readonly friendly = true;
}

const PRIVATE_FILES = ['idp.db', 'idp.db-wal', 'idp.db-shm', 'master.key'];

function ours(st: fs.Stats) {
	return typeof process.getuid !== 'function' || st.uid === process.getuid();
}

function whoami() {
	const uid = process.getuid?.();
	const gid = process.getgid?.();
	return uid === undefined ? null : { uid, gid: gid ?? uid };
}

function unwritable(dir: string, what: string): StartupError {
	const me = whoami();
	const owner = me ? `${me.uid}:${me.gid}` : '1000:1000';
	return new StartupError(
		[
			`idp can't write to ${what}.`,
			'',
			`idp runs as uid ${me?.uid ?? 1000} and keeps its database and master key in ${dir}.`,
			'Give that user the directory, on the host (for a bind mount, the host directory you',
			`mount at ${dir}):`,
			'',
			`  chown -R ${owner} ${dir}`,
			'',
			'or point IDP_DATA_DIR somewhere idp can write.'
		].join('\n')
	);
}

/** Create (0700) and check the data dir; tighten modes of our files in it. */
export function prepareDataDir(dir: string) {
	try {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
			throw unwritable(dir, `${dir} (it doesn't exist and can't be created)`);
		throw e;
	}
	try {
		fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
	} catch {
		throw unwritable(dir, dir);
	}
	const st = fs.statSync(dir);
	if (ours(st) && st.mode & 0o077) {
		try {
			fs.chmodSync(dir, 0o700);
		} catch {
			/* a mount that doesn't do modes; not fatal */
		}
	}
	for (const name of PRIVATE_FILES) {
		const file = path.join(dir, name);
		let fst: fs.Stats;
		try {
			fst = fs.statSync(file);
		} catch {
			continue;
		}
		try {
			fs.accessSync(file, fs.constants.R_OK | fs.constants.W_OK);
		} catch {
			if (name !== 'master.key') throw unwritable(dir, file);
		}
		if (ours(fst) && fst.mode & 0o077) {
			try {
				fs.chmodSync(file, 0o600);
			} catch {
				/* not fatal */
			}
		}
	}
}
