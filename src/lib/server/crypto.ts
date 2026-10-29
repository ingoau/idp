import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Keys {
	master: Buffer;
	/** Where the key came from, for the startup log. */
	origin: 'file-env' | 'env' | 'generated' | 'data';
	secrets: Buffer; // client secrets, webhook secrets, LDAP service passwords
	encryption: Buffer; // AES-256-GCM for TOTP seeds
	cookies: Buffer; // oidc-provider cookie signing
	tokens: Buffer; // HMAC for ephemeral tokens
}

function hkdf(master: Buffer, info: string): Buffer {
	return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), info, 32));
}

/** Master key: IDP_MASTER_KEY_FILE, then IDP_MASTER_KEY, else /data/master.key (created if missing). */
export function loadKeys(dataDir: string, env = process.env): Keys {
	let master: Buffer;
	let origin: Keys['origin'];
	const decode = (s: string) => {
		const t = s.trim();
		const b = /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64url');
		if (b.length < 32)
			throw new Error('The master key must be at least 32 bytes (64 hex characters)');
		return b;
	};
	if (env.IDP_MASTER_KEY_FILE) {
		master = decode(fs.readFileSync(env.IDP_MASTER_KEY_FILE, 'utf8'));
		origin = 'file-env';
	} else if (env.IDP_MASTER_KEY) {
		master = decode(env.IDP_MASTER_KEY);
		origin = 'env';
	} else {
		const file = path.join(dataDir, 'master.key');
		if (fs.existsSync(file)) {
			master = decode(fs.readFileSync(file, 'utf8'));
			origin = 'data';
		} else {
			master = crypto.randomBytes(32);
			fs.mkdirSync(dataDir, { recursive: true });
			fs.writeFileSync(file, master.toString('hex') + '\n', { mode: 0o600 });
			origin = 'generated';
		}
	}
	return {
		master,
		origin,
		secrets: hkdf(master, 'idp:secrets:v1'),
		encryption: hkdf(master, 'idp:encryption:v1'),
		cookies: hkdf(master, 'idp:cookies:v1'),
		tokens: hkdf(master, 'idp:tokens:v1')
	};
}

/** base64url(HMAC-SHA256(secrets_key, "client-secret:v1:" + client_id + ":" + generation)) */
export function deriveClientSecret(
	keys: Keys,
	clientId: string,
	generation: number,
	prefix = false
): string {
	const mac = crypto
		.createHmac('sha256', keys.secrets)
		.update(`client-secret:v1:${clientId}:${generation}`)
		.digest('base64url');
	return (prefix ? 'idp_' : '') + mac;
}

export function deriveSecret(keys: Keys, purpose: string): string {
	return crypto.createHmac('sha256', keys.secrets).update(purpose).digest('base64url');
}

export function encrypt(keys: Keys, plain: string): string {
	const iv = crypto.randomBytes(12);
	const c = crypto.createCipheriv('aes-256-gcm', keys.encryption, iv);
	const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
	return [
		'v1',
		iv.toString('base64url'),
		ct.toString('base64url'),
		c.getAuthTag().toString('base64url')
	].join('.');
}

export function decrypt(keys: Keys, box: string): string {
	const [v, iv, ct, tag] = box.split('.');
	if (v !== 'v1') throw new Error('Unknown ciphertext version');
	const d = crypto.createDecipheriv('aes-256-gcm', keys.encryption, Buffer.from(iv, 'base64url'));
	d.setAuthTag(Buffer.from(tag, 'base64url'));
	return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

export function sha256(s: string | Buffer): string {
	return crypto.createHash('sha256').update(s).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
	const ab = Buffer.from(a);
	const bb = Buffer.from(b);
	return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function randomId(bytes = 16): string {
	return crypto.randomBytes(bytes).toString('base64url');
}

const ALNUM = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOWER = 'abcdefghijkmnpqrstuvwxyz23456789';

function pick(alphabet: string, n: number): string {
	let out = '';
	for (let i = 0; i < n; i++) out += alphabet[crypto.randomInt(alphabet.length)];
	return out;
}

/** Readable link tokens like `b7Kq-9mXe-T2pa-Vw4c` (~95 bits). */
export function linkToken(): string {
	return [pick(ALNUM, 4), pick(ALNUM, 4), pick(ALNUM, 4), pick(ALNUM, 4)].join('-');
}

/** Recovery codes like `7KQ2-M8XA`. */
export function recoveryCode(): string {
	return `${pick(UPPER, 4)}-${pick(UPPER, 4)}`;
}

/** App passwords like `tqbx-7wen-pk2r-mz4d`. */
export function appPassword(): string {
	return [pick(LOWER, 4), pick(LOWER, 4), pick(LOWER, 4), pick(LOWER, 4)].join('-');
}

/** Reference codes like `7F3A-91C2`, shown on error pages and searchable in Activity. */
export function refCode(): string {
	const hex = crypto.randomBytes(4).toString('hex').toUpperCase();
	return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export function numericCode(digits = 6): string {
	return String(crypto.randomInt(0, 10 ** digits)).padStart(digits, '0');
}

/**
 * What a signed token is for. Each type has its own HMAC subkey (HKDF of the token key) and the
 * type is inside the signed body too, so a token made for one purpose never verifies as another.
 */
export type TokenType =
	| 'login' // pending sign-in (username typed, no factor yet)
	| 'setup' // may register a passkey for an account (setup link, invite, wizard)
	| 'wizard' // first-run wizard progress
	| 'reset2' // a password reset that passed the account's existing second factor
	| 'totp-enrol' // TOTP secret being set up
	| 'upstream-flow' // upstream round trip state
	| 'upstream-result' // upstream outcome for the result page
	| 'fa' // forward-auth cookie
	| 'test';

const subkeys = new WeakMap<Buffer, Map<string, Buffer>>();

function tokenKey(keys: Keys, typ: TokenType): Buffer {
	let m = subkeys.get(keys.tokens);
	if (!m) subkeys.set(keys.tokens, (m = new Map()));
	let k = m.get(typ);
	if (!k) m.set(typ, (k = hkdf(keys.tokens, `idp:token:${typ}:v1`)));
	return k;
}

/** Short-lived HMAC'd tokens for stateless round-trips (e.g. upstream state). */
export function signToken(keys: Keys, typ: TokenType, payload: object, ttlMs: number): string {
	const body = Buffer.from(JSON.stringify({ ...payload, typ, exp: Date.now() + ttlMs })).toString(
		'base64url'
	);
	const mac = crypto.createHmac('sha256', tokenKey(keys, typ)).update(body).digest('base64url');
	return `${body}.${mac}`;
}

export function verifyToken<T>(keys: Keys, typ: TokenType, token: string): T | null {
	if (typeof token !== 'string') return null;
	const [body, mac, extra] = token.split('.');
	if (!body || !mac || extra !== undefined) return null;
	const expect = crypto.createHmac('sha256', tokenKey(keys, typ)).update(body).digest('base64url');
	if (!safeEqual(mac, expect)) return null;
	let data: { typ?: unknown; exp?: unknown };
	try {
		data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
	} catch {
		return null;
	}
	if (!data || data.typ !== typ) return null;
	if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
	return data as T;
}
