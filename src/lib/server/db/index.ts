import path from 'node:path';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB } from './schema.ts';
import { prepareDataDir } from './datadir.ts';

export type Db = Kysely<DB>;

// Migrations run on startup, in order; PRAGMA user_version records the last one applied.
// Shipped migrations are frozen: never edit or reorder one that has been released (databases
// out there already ran it). To change the schema, append a new migration at the end.
const MIGRATIONS: string[] = [
	// 1 — initial schema (frozen).
	`
	CREATE TABLE users (
		id TEXT PRIMARY KEY,
		username TEXT NOT NULL UNIQUE,
		email TEXT UNIQUE COLLATE NOCASE,
		email_verified INTEGER NOT NULL DEFAULT 0,
		name TEXT NOT NULL,
		avatar TEXT,
		password_hash TEXT,
		password_set_at INTEGER,
		created_at INTEGER NOT NULL,
		created_by TEXT,
		disabled_at INTEGER,
		disabled_by TEXT,
		last_seen_at INTEGER,
		enrol_required_since INTEGER,
		grace_until INTEGER,
		backup_prompt_dismissed INTEGER NOT NULL DEFAULT 0,
		signed_out_all_at INTEGER,
		signed_out_all_by TEXT,
		invited INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE passkeys (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		public_key BLOB NOT NULL,
		counter INTEGER NOT NULL,
		transports TEXT,
		name TEXT NOT NULL,
		aaguid TEXT,
		device_type TEXT NOT NULL,
		backed_up INTEGER NOT NULL,
		uv INTEGER NOT NULL DEFAULT 1,
		created_at INTEGER NOT NULL,
		last_used_at INTEGER,
		rp_id TEXT NOT NULL
	);
	CREATE INDEX passkeys_user ON passkeys(user_id);
	CREATE TABLE totp (
		user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		secret_enc TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		last_step INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE recovery_codes (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		code_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		used_at INTEGER
	);
	CREATE INDEX recovery_user ON recovery_codes(user_id);
	CREATE TABLE app_passwords (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		client_key TEXT NOT NULL,
		name TEXT NOT NULL,
		hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		last_used_at INTEGER
	);
	CREATE INDEX app_passwords_user ON app_passwords(user_id);
	CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		last_seen_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		remember INTEGER NOT NULL DEFAULT 1,
		user_agent TEXT,
		ip TEXT,
		factors TEXT NOT NULL DEFAULT '[]',
		sudo_until INTEGER,
		revoked_at INTEGER,
		revoked_reason TEXT,
		upstream TEXT,
		upstream_synced_at INTEGER,
		enrol_skipped_at INTEGER
	);
	CREATE INDEX sessions_user ON sessions(user_id);
	CREATE TABLE memberships (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		group_key TEXT NOT NULL,
		source TEXT NOT NULL,
		upstream TEXT,
		added_by TEXT,
		added_at INTEGER NOT NULL,
		PRIMARY KEY (user_id, group_key)
	);
	CREATE INDEX memberships_group ON memberships(group_key);
	CREATE TABLE attribute_values (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		attr_key TEXT NOT NULL,
		value TEXT NOT NULL,
		updated_at INTEGER NOT NULL,
		updated_by TEXT,
		PRIMARY KEY (user_id, attr_key)
	);
	CREATE TABLE invites (
		id TEXT PRIMARY KEY,
		token_hash TEXT NOT NULL UNIQUE,
		created_by TEXT,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		max_uses INTEGER NOT NULL,
		uses INTEGER NOT NULL DEFAULT 0,
		revoked_at INTEGER,
		groups TEXT NOT NULL,
		note TEXT
	);
	CREATE TABLE setup_links (
		id TEXT PRIMARY KEY,
		token_hash TEXT NOT NULL UNIQUE,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		purpose TEXT NOT NULL,
		created_by TEXT,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		used_at INTEGER,
		revoked_at INTEGER
	);
	CREATE TABLE join_requests (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		group_key TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		status TEXT NOT NULL,
		decided_by TEXT,
		decided_at INTEGER
	);
	CREATE INDEX join_requests_group ON join_requests(group_key, status);
	CREATE TABLE consents (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		client_key TEXT NOT NULL,
		scopes TEXT NOT NULL,
		claims TEXT NOT NULL,
		granted_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		PRIMARY KEY (user_id, client_key)
	);
	CREATE TABLE upstream_links (
		upstream TEXT NOT NULL,
		subject TEXT NOT NULL,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		login TEXT,
		email TEXT,
		linked_at INTEGER NOT NULL,
		last_login_at INTEGER,
		PRIMARY KEY (upstream, subject)
	);
	CREATE INDEX upstream_links_user ON upstream_links(user_id);
	CREATE TABLE client_state (
		client_key TEXT PRIMARY KEY,
		generation INTEGER NOT NULL DEFAULT 1,
		prev_generation INTEGER,
		prev_valid_until INTEGER,
		issuer_seen TEXT,
		issuer_seen_at INTEGER,
		last_login_at INTEGER
	);
	CREATE TABLE audit (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		at INTEGER NOT NULL,
		ref TEXT,
		actor_id TEXT,
		actor_name TEXT,
		action TEXT NOT NULL,
		target_type TEXT,
		target_id TEXT,
		target_name TEXT,
		client_key TEXT,
		ip TEXT,
		user_agent TEXT,
		via TEXT,
		details TEXT
	);
	CREATE INDEX audit_at ON audit(at);
	CREATE INDEX audit_ref ON audit(ref);
	CREATE INDEX audit_target ON audit(target_id);
	CREATE TABLE webhook_deliveries (
		id TEXT PRIMARY KEY,
		webhook TEXT NOT NULL,
		event TEXT NOT NULL,
		payload TEXT NOT NULL,
		status TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		next_attempt_at INTEGER,
		last_error TEXT,
		last_status INTEGER,
		created_at INTEGER NOT NULL,
		delivered_at INTEGER
	);
	CREATE INDEX webhook_due ON webhook_deliveries(status, next_attempt_at);
	CREATE TABLE oidc_store (
		id TEXT PRIMARY KEY,
		model TEXT NOT NULL,
		payload TEXT NOT NULL,
		expires_at INTEGER,
		grant_id TEXT,
		user_code TEXT,
		uid TEXT,
		consumed_at INTEGER
	);
	CREATE INDEX oidc_grant ON oidc_store(grant_id);
	CREATE INDEX oidc_uid ON oidc_store(uid);
	CREATE INDEX oidc_user_code ON oidc_store(user_code);
	CREATE INDEX oidc_expires ON oidc_store(expires_at);
	CREATE TABLE redirect_blocks (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		client_key TEXT NOT NULL,
		uri TEXT NOT NULL,
		same_site INTEGER NOT NULL,
		count INTEGER NOT NULL,
		first_at INTEGER NOT NULL,
		last_at INTEGER NOT NULL,
		ref TEXT NOT NULL,
		user_id TEXT,
		resolved_at INTEGER
	);
	CREATE TABLE email_codes (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		purpose TEXT NOT NULL,
		code_hash TEXT NOT NULL,
		email TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		used_at INTEGER
	);
	CREATE TABLE pins (
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		item TEXT NOT NULL,
		position INTEGER NOT NULL,
		PRIMARY KEY (user_id, item)
	);
	CREATE TABLE notifications (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		kind TEXT NOT NULL,
		data TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		read_at INTEGER
	);
	CREATE TABLE help_requests (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		kind TEXT NOT NULL,
		data TEXT,
		created_at INTEGER NOT NULL,
		resolved_at INTEGER,
		resolved_by TEXT
	);
	CREATE TABLE kv (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE config_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		at INTEGER NOT NULL,
		ok INTEGER NOT NULL,
		files TEXT NOT NULL,
		summary TEXT NOT NULL
	);
	CREATE TABLE config_snapshots (
		path TEXT PRIMARY KEY,
		text TEXT NOT NULL,
		at INTEGER NOT NULL
	);
	CREATE TABLE client_logins (
		session_id TEXT NOT NULL,
		client_key TEXT NOT NULL,
		user_id TEXT NOT NULL,
		sid TEXT,
		oidc_session TEXT,
		at INTEGER NOT NULL,
		PRIMARY KEY (session_id, client_key)
	);
	CREATE INDEX client_logins_user ON client_logins(user_id);
	CREATE TABLE handoffs (
		code_hash TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		state TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		used_at INTEGER
	);
	`,
	// 2 — persistent rate limits (survive restarts).
	`
	CREATE TABLE rate_limits (
		key TEXT PRIMARY KEY,
		failures INTEGER NOT NULL,
		last INTEGER NOT NULL
	);
	CREATE INDEX rate_limits_last ON rate_limits(last);
	CREATE TABLE rate_limit_ips (
		kind TEXT NOT NULL,
		ip TEXT NOT NULL,
		account TEXT NOT NULL,
		failures INTEGER NOT NULL,
		last INTEGER NOT NULL,
		PRIMARY KEY (kind, ip, account)
	);
	CREATE INDEX rate_limit_ips_last ON rate_limit_ips(last);
	`,
	// 3 — user_id indexes for deletes/lookups; account+client columns on oidc_store so grants
	// can be found without parsing every payload.
	`
	CREATE INDEX join_requests_user ON join_requests(user_id);
	CREATE INDEX setup_links_user ON setup_links(user_id);
	CREATE INDEX email_codes_user ON email_codes(user_id);
	CREATE INDEX notifications_user ON notifications(user_id);
	CREATE INDEX help_requests_user ON help_requests(user_id);
	CREATE INDEX handoffs_user ON handoffs(user_id);
	CREATE INDEX redirect_blocks_client ON redirect_blocks(client_key, resolved_at);
	ALTER TABLE oidc_store ADD COLUMN account_id TEXT;
	ALTER TABLE oidc_store ADD COLUMN client_id TEXT;
	UPDATE oidc_store SET account_id = json_extract(payload, '$.accountId'),
		client_id = json_extract(payload, '$.clientId');
	CREATE INDEX oidc_account_client ON oidc_store(model, account_id, client_id);
	`,
	// 4 — outgoing email queue: sign-in never waits for SMTP, and failed mail is retried.
	`
	CREATE TABLE email_outbox (
		id TEXT PRIMARY KEY,
		"to" TEXT NOT NULL,
		template TEXT NOT NULL,
		subject TEXT NOT NULL,
		text TEXT,
		html TEXT,
		status TEXT NOT NULL DEFAULT 'pending',
		attempts INTEGER NOT NULL DEFAULT 0,
		next_attempt_at INTEGER,
		last_error TEXT,
		created_at INTEGER NOT NULL,
		sent_at INTEGER,
		expires_at INTEGER,
		sensitive INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX email_outbox_due ON email_outbox(status, next_attempt_at);
	CREATE INDEX email_outbox_created ON email_outbox(created_at);
	`,
	// 5 — outbox leases (a crashed send is picked up again), encrypted secret mail, a retry
	// clock separate from created_at; webhook deliveries are claimed the same way.
	`
	ALTER TABLE email_outbox ADD COLUMN claimed_at INTEGER;
	ALTER TABLE email_outbox ADD COLUMN retry_base_at INTEGER;
	ALTER TABLE email_outbox ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE webhook_deliveries ADD COLUMN claimed_at INTEGER;
	`,
	// 6 — a domain-move handoff carries the old session's factors (JSON), not a fresh "link".
	`
	ALTER TABLE handoffs ADD COLUMN factors TEXT;
	`
];

/** Schema version this build migrates to (PRAGMA user_version). */
export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(file: string): { db: Db; sqlite: Database.Database } {
	if (file !== ':memory:') prepareDataDir(path.dirname(file));
	const sqlite = new Database(file);
	sqlite.pragma('journal_mode = WAL');
	sqlite.pragma('foreign_keys = ON');
	sqlite.pragma('busy_timeout = 5000');
	sqlite.pragma('synchronous = NORMAL');
	migrate(sqlite);
	// The database (and its -wal/-shm, which exist now) may have been made with a looser umask.
	if (file !== ':memory:') prepareDataDir(path.dirname(file));
	const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
	return { db, sqlite };
}

export function migrate(sqlite: Database.Database): number {
	const current = sqlite.pragma('user_version', { simple: true }) as number;
	// A database from a newer idp: refuse rather than run old code against an unknown schema.
	if (current > MIGRATIONS.length)
		throw new Error(
			`This database was created by a newer version of idp (schema ${current}, this version knows ${MIGRATIONS.length}). Downgrades aren't supported: run the newer version, or restore a backup made with this one.`
		);
	for (let v = current; v < MIGRATIONS.length; v++) {
		sqlite.transaction(() => {
			sqlite.exec(MIGRATIONS[v]);
			sqlite.pragma(`user_version = ${v + 1}`);
		})();
	}
	return MIGRATIONS.length - current;
}
