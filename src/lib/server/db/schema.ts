// Table types for Kysely. Timestamps are unix milliseconds; JSON columns are TEXT.
import type { Generated, Insertable, Selectable, Updateable } from 'kysely';

export interface UserTable {
	id: string; // `sub`, a random UUID, never reused
	username: string;
	email: string | null;
	email_verified: number;
	name: string;
	avatar: string | null; // data URL, small
	password_hash: string | null;
	password_set_at: number | null;
	created_at: number;
	created_by: string | null;
	disabled_at: number | null;
	disabled_by: string | null;
	last_seen_at: number | null;
	/** When this user's required level first exceeded what they have enrolled. */
	enrol_required_since: number | null;
	/** Grace period override (admin "Give 7 more days"). */
	grace_until: number | null;
	backup_prompt_dismissed: number;
	signed_out_all_at: number | null;
	signed_out_all_by: string | null;
	/** Set when an admin created the account and it has never been used. */
	invited: number;
}

export interface PasskeyTable {
	id: string; // credential ID, base64url
	user_id: string;
	public_key: Uint8Array;
	counter: number;
	transports: string | null; // JSON
	name: string;
	aaguid: string | null;
	device_type: string; // singleDevice | multiDevice
	backed_up: number;
	/** Whether it verified the user (PIN, biometrics) at registration or last use. */
	uv: number;
	created_at: number;
	last_used_at: number | null;
	rp_id: string;
}

export interface TotpTable {
	user_id: string;
	secret_enc: string;
	created_at: number;
	last_step: number;
}

export interface RecoveryCodeTable {
	id: Generated<number>;
	user_id: string;
	code_hash: string;
	created_at: number;
	used_at: number | null;
}

export interface AppPasswordTable {
	id: string;
	user_id: string;
	client_key: string;
	name: string;
	hash: string;
	created_at: number;
	last_used_at: number | null;
}

export interface SessionTable {
	id: string; // sha256 of the cookie token
	user_id: string;
	created_at: number;
	last_seen_at: number;
	expires_at: number;
	remember: number;
	user_agent: string | null;
	ip: string | null;
	/** JSON: FactorUse[] */
	factors: string;
	sudo_until: number | null;
	revoked_at: number | null;
	revoked_reason: string | null;
	/** Upstream identity this session was created from (for resync). */
	upstream: string | null;
	upstream_synced_at: number | null;
	enrol_skipped_at: number | null;
}

export interface MembershipTable {
	user_id: string;
	group_key: string;
	source: string; // manual | invite | request | upstream | import | setup
	upstream: string | null;
	added_by: string | null;
	added_at: number;
}

export interface AttributeValueTable {
	user_id: string;
	attr_key: string;
	value: string; // JSON
	updated_at: number;
	updated_by: string | null;
}

export interface InviteTable {
	id: string;
	token_hash: string;
	created_by: string | null;
	created_at: number;
	expires_at: number;
	max_uses: number;
	uses: number;
	revoked_at: number | null;
	groups: string; // JSON string[]
	note: string | null;
}

export interface SetupLinkTable {
	id: string;
	token_hash: string;
	user_id: string;
	purpose: string; // setup | reset | recover | import | bootstrap
	created_by: string | null;
	created_at: number;
	expires_at: number;
	used_at: number | null;
	revoked_at: number | null;
}

export interface JoinRequestTable {
	id: string;
	user_id: string;
	group_key: string;
	created_at: number;
	expires_at: number;
	status: string; // pending | approved | denied | expired | withdrawn
	decided_by: string | null;
	decided_at: number | null;
}

export interface ConsentTable {
	user_id: string;
	client_key: string;
	scopes: string; // JSON string[]
	claims: string; // JSON string[] (attribute keys + standard claims)
	granted_at: number;
	updated_at: number;
}

export interface UpstreamLinkTable {
	upstream: string;
	subject: string;
	user_id: string;
	login: string | null;
	email: string | null;
	linked_at: number;
	last_login_at: number | null;
}

export interface ClientStateTable {
	client_key: string;
	generation: number;
	prev_generation: number | null;
	prev_valid_until: number | null;
	issuer_seen: string | null; // last issuer this client logged in against (migration checklist)
	issuer_seen_at: number | null;
	last_login_at: number | null;
}

export interface AuditTable {
	id: Generated<number>;
	at: number;
	ref: string | null;
	actor_id: string | null;
	actor_name: string | null;
	action: string;
	target_type: string | null;
	target_id: string | null;
	target_name: string | null;
	client_key: string | null;
	ip: string | null;
	user_agent: string | null;
	via: string | null; // admin-ui | portal | cli | system | api
	details: string | null; // JSON
}

export interface WebhookDeliveryTable {
	id: string;
	webhook: string;
	event: string;
	payload: string;
	status: string; // pending | sending | delivered | failed
	attempts: number;
	next_attempt_at: number | null;
	last_error: string | null;
	last_status: number | null;
	created_at: number;
	delivered_at: number | null;
	/** When a worker claimed it (status `sending`); a stale claim is put back to `pending`. */
	claimed_at: number | null;
}

export interface EmailOutboxTable {
	id: string;
	to: string;
	template: string;
	subject: string;
	/** Cleared once a sensitive row is sent, expired or failed. */
	text: string | null;
	html: string | null;
	status: string; // pending | sending | sent | failed | expired
	attempts: number;
	next_attempt_at: number | null;
	last_error: string | null;
	created_at: number;
	sent_at: number | null;
	expires_at: number | null;
	sensitive: number;
	/** When a worker claimed it (status `sending`); a stale claim is put back to `pending`. */
	claimed_at: number | null;
	/** Set by an admin retry: the 24-hour give-up clock counts from here instead of created_at. */
	retry_base_at: number | null;
	/** 1: subject/text/html are AES-GCM boxes (sensitive mail while it waits). */
	encrypted: number;
}

export interface OidcStoreTable {
	id: string; // `${model}:${id}`
	model: string;
	payload: string;
	expires_at: number | null;
	grant_id: string | null;
	user_code: string | null;
	uid: string | null;
	consumed_at: number | null;
	account_id?: string | null;
	client_id?: string | null;
}

export interface RedirectBlockTable {
	id: Generated<number>;
	client_key: string;
	uri: string;
	same_site: number;
	count: number;
	first_at: number;
	last_at: number;
	ref: string;
	user_id: string | null;
	resolved_at: number | null;
}

export interface EmailCodeTable {
	id: string;
	user_id: string;
	purpose: string; // login | verify
	code_hash: string;
	email: string;
	created_at: number;
	expires_at: number;
	attempts: number;
	used_at: number | null;
}

export interface PinTable {
	user_id: string;
	item: string; // client key or `fa:<host>`
	position: number;
}

export interface NotificationTable {
	id: string;
	user_id: string;
	kind: string;
	data: string; // JSON
	created_at: number;
	read_at: number | null;
}

export interface HelpRequestTable {
	id: string;
	user_id: string;
	kind: string; // enrolment
	data: string | null;
	created_at: number;
	resolved_at: number | null;
	resolved_by: string | null;
}

export interface KvTable {
	key: string;
	value: string;
	updated_at: number;
}

export interface ConfigEventTable {
	id: Generated<number>;
	at: number;
	ok: number;
	files: string; // JSON: changed relative paths
	summary: string; // JSON: plan lines / problems
}

export interface ConfigSnapshotTable {
	path: string;
	text: string;
	at: number;
}

export interface ClientLoginTable {
	session_id: string; // our session
	client_key: string;
	user_id: string;
	sid: string | null; // oidc-provider sid for this client
	oidc_session: string | null; // oidc-provider Session uid
	at: number;
}

export interface HandoffTable {
	code_hash: string;
	user_id: string;
	state: string;
	created_at: number;
	expires_at: number;
	used_at: number | null;
	/** JSON FactorUse[] of the session that minted it. */
	factors: string | null;
}

export interface RateLimitTable {
	key: string;
	failures: number;
	last: number;
}

export interface RateLimitIpTable {
	kind: string;
	ip: string;
	account: string;
	failures: number;
	last: number;
}

export interface DB {
	users: UserTable;
	passkeys: PasskeyTable;
	totp: TotpTable;
	recovery_codes: RecoveryCodeTable;
	app_passwords: AppPasswordTable;
	sessions: SessionTable;
	memberships: MembershipTable;
	attribute_values: AttributeValueTable;
	invites: InviteTable;
	setup_links: SetupLinkTable;
	join_requests: JoinRequestTable;
	consents: ConsentTable;
	upstream_links: UpstreamLinkTable;
	client_state: ClientStateTable;
	audit: AuditTable;
	webhook_deliveries: WebhookDeliveryTable;
	email_outbox: EmailOutboxTable;
	oidc_store: OidcStoreTable;
	redirect_blocks: RedirectBlockTable;
	email_codes: EmailCodeTable;
	pins: PinTable;
	notifications: NotificationTable;
	help_requests: HelpRequestTable;
	kv: KvTable;
	config_events: ConfigEventTable;
	config_snapshots: ConfigSnapshotTable;
	handoffs: HandoffTable;
	client_logins: ClientLoginTable;
	rate_limits: RateLimitTable;
	rate_limit_ips: RateLimitIpTable;
}

export type User = Selectable<UserTable>;
export type NewUser = Insertable<UserTable>;
export type UserUpdate = Updateable<UserTable>;
export type Session = Selectable<SessionTable>;
export type Passkey = Selectable<PasskeyTable>;
export type Membership = Selectable<MembershipTable>;
export type AuditRow = Selectable<AuditTable>;
