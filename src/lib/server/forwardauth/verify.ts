// /verify for Caddy, Traefik, nginx and Nginx Proxy Manager. Answers from an in-memory
// cache that the event bus invalidates, because the proxy calls it on every request.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Runtime } from '../runtime.ts';
import { levelIndex, type ResolvedRule } from '../config/resolve.ts';
import type { Level } from '../config/schema.ts';
import { randomId, sha256, signToken, verifyToken } from '../crypto.ts';
import { inAllowed, userGroups, findUserByLogin } from '../services/directory.ts';
import { requirementMet, type FactorUse } from '../auth/levels.ts';
import { verifyAppPassword } from '../auth/factors.ts';
import { check as rlCheck, fail as rlFail, succeed as rlSucceed } from '../auth/ratelimit.ts';
import { verifies } from '../metrics.ts';
import { upstreamStale } from '../upstreams/service.ts';

export const FA_COOKIE = 'idp_fa';
const FA_TTL = 12 * 3600e3;

interface CachedSession {
	userId: string;
	username: string;
	name: string;
	email: string | null;
	groups: string[];
	factors: FactorUse[];
	expiresAt: number;
	cachedAt: number;
	/** Last time this session's last_seen_at was written. */
	touchedAt: number;
}

interface FaCacheState {
	m: Map<string, CachedSession>;
	/** Bumped on every invalidation: a DB read that started before it must not be cached. */
	gen: number;
}

export function faCacheState(rt: Runtime): FaCacheState {
	return rt.feature('fa.cache', () => {
		const st: FaCacheState = { m: new Map(), gen: 0 };
		const m = st.m;
		rt.bus.subscribe((e) => {
			if (e.type === 'session-changed') {
				st.gen++;
				m.delete(e.sessionId);
			} else if (e.type === 'signed-out') {
				st.gen++;
				if (e.sessionIds) e.sessionIds.forEach((id) => m.delete(id));
				else for (const [k, v] of m) if (v.userId === e.userId) m.delete(k);
			} else if (
				e.type === 'membership-changed' ||
				e.type === 'apps-changed' ||
				e.type === 'user-changed' ||
				e.type === 'security-changed'
			) {
				st.gen++;
				const ids = 'userIds' in e ? e.userIds : 'userId' in e ? [e.userId] : undefined;
				if (!ids) m.clear();
				else for (const [k, v] of m) if (ids.includes(v.userId)) m.delete(k);
			} else if (e.type === 'config-changed') {
				st.gen++;
				m.clear();
			}
		});
		return st;
	});
}

export function faCache(rt: Runtime) {
	return faCacheState(rt).m;
}

/** Forward-auth use keeps the portal session alive (idle timeout), at most once a minute. */
async function touchSession(rt: Runtime, sessionId: string, s: CachedSession, now: number) {
	if (now - s.touchedAt < 60_000) return;
	s.touchedAt = now;
	await rt.db
		.updateTable('sessions')
		.set({ last_seen_at: now })
		.where('id', '=', sessionId)
		.where('last_seen_at', '<', now - 60_000)
		.execute();
	await rt.db
		.updateTable('users')
		.set({ last_seen_at: now })
		.where('id', '=', s.userId)
		.where((eb) => eb.or([eb('last_seen_at', 'is', null), eb('last_seen_at', '<', now - 60_000)]))
		.execute();
}

/** Token for the forward-auth cookie, tied to a portal session. */
export function faToken(rt: Runtime, sessionId: string): string {
	return signToken(rt.keys, 'fa', { s: sessionId }, FA_TTL);
}

interface FaHandoff {
	token: string;
	rd: string;
	/** idp's host under the target's domain, where /fa/set runs. */
	base: string;
	/** sha256 of the nonce cookie set in the browser that finished signing in. */
	nonce: string;
	/** sha256 of the second nonce cookie set at `base`, once /fa/set was first opened. */
	n2?: string;
	/** The browser that finished signing in vouched for `n2` (via /fa/confirm). */
	confirmed?: boolean;
	expires: number;
}

const HANDOFF_TTL = 120_000;
/** Nonce cookies binding a handoff to the browser (host-only, path /fa). */
export const FA_NONCE = 'idp_fa_n';
export const FA_NONCE2 = 'idp_fa_n2';

function handoffs(rt: Runtime) {
	return rt.feature('fa.handoffs', () => new Map<string, FaHandoff>());
}

/**
 * A single-use, short-lived code that lets idp's host under another domain set the
 * forward-auth cookie there. The cookie value never travels in a URL, and the code is bound
 * to the browser that finished signing in: that browser gets a nonce cookie now, and /fa/set
 * only completes when it can prove it has it (directly when it's the same host, otherwise by
 * bouncing through /fa/confirm on the main host).
 */
export function faHandoff(
	rt: Runtime,
	token: string,
	rd: string,
	base: string
): { code: string; nonce: string } {
	const m = handoffs(rt);
	const now = Date.now();
	for (const [k, v] of m) if (v.expires < now) m.delete(k);
	const code = randomId(24);
	const nonce = randomId(24);
	m.set(code, { token, rd, base, nonce: sha256(nonce), expires: now + HANDOFF_TTL });
	return { code, nonce };
}

export type HandoffStep =
	| { kind: 'done'; token: string; rd: string }
	/** Set FA_NONCE2 = n2 here and send the browser to the main host's /fa/confirm. */
	| { kind: 'confirm'; n2: string }
	| { kind: 'bad' };

/** /fa/set: redeem a code with the nonce cookies this host can see. */
export function redeemFaHandoff(
	rt: Runtime,
	code: string,
	cookies: { nonce?: string; n2?: string }
): HandoffStep {
	const m = handoffs(rt);
	const h = m.get(code);
	if (!h || h.expires < Date.now()) {
		m.delete(code);
		return { kind: 'bad' };
	}
	const direct = !!cookies.nonce && sha256(cookies.nonce) === h.nonce;
	const viaConfirm = !!h.confirmed && !!h.n2 && !!cookies.n2 && sha256(cookies.n2) === h.n2;
	if (direct || viaConfirm) {
		m.delete(code);
		return { kind: 'done', token: h.token, rd: h.rd };
	}
	if (!h.n2) {
		const n2 = randomId(24);
		h.n2 = sha256(n2);
		return { kind: 'confirm', n2 };
	}
	m.delete(code);
	return { kind: 'bad' };
}

/** /fa/confirm on the main host: the browser holding the first nonce vouches for /fa/set. */
export function confirmFaHandoff(
	rt: Runtime,
	code: string,
	nonce: string | undefined
): string | null {
	const m = handoffs(rt);
	const h = m.get(code);
	if (!h || h.expires < Date.now() || !h.n2 || h.confirmed || !nonce || sha256(nonce) !== h.nonce) {
		m.delete(code);
		return null;
	}
	h.confirmed = true;
	return h.base;
}

export function faCookieHeader(rt: Runtime, token: string, domain: string): string {
	const secure = rt.config.url.startsWith('https://');
	return `${FA_COOKIE}=${token}; Domain=${domain}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${FA_TTL / 1000}${secure ? '; Secure' : ''}`;
}

/** Lookups in flight, so a burst of parallel requests for one session reads it once. */
function inflight(rt: Runtime) {
	return rt.feature(
		'fa.inflight',
		() => new Map<string, { gen: number; p: Promise<CachedSession | null> }>()
	);
}

async function sessionFor(rt: Runtime, sessionId: string): Promise<CachedSession | null> {
	const st = faCacheState(rt);
	const hit = st.m.get(sessionId);
	if (hit && Date.now() - hit.cachedAt < 60_000) {
		await touchSession(rt, sessionId, hit, Date.now());
		return hit;
	}
	const fl = inflight(rt);
	const pending = fl.get(sessionId);
	if (pending && pending.gen === st.gen) return pending.p;
	const p = readSession(rt, sessionId).finally(() => {
		if (fl.get(sessionId)?.p === p) fl.delete(sessionId);
	});
	fl.set(sessionId, { gen: st.gen, p });
	return p;
}

async function readSession(rt: Runtime, sessionId: string): Promise<CachedSession | null> {
	const st = faCacheState(rt);
	const cache = st.m;
	const gen = st.gen;
	const row = await rt.db
		.selectFrom('sessions')
		.innerJoin('users', 'users.id', 'sessions.user_id')
		.select([
			'sessions.user_id',
			'sessions.factors',
			'sessions.expires_at',
			'sessions.last_seen_at',
			'sessions.revoked_at',
			'sessions.upstream',
			'sessions.upstream_synced_at',
			'users.username',
			'users.name',
			'users.email',
			'users.disabled_at'
		])
		.where('sessions.id', '=', sessionId)
		.executeTakeFirst();
	const now = Date.now();
	if (
		!row ||
		row.revoked_at ||
		row.disabled_at ||
		row.expires_at < now ||
		row.last_seen_at + rt.config.sessions.idleMs < now ||
		upstreamStale(rt, row)
	) {
		cache.delete(sessionId);
		return null;
	}
	const s: CachedSession = {
		userId: row.user_id,
		username: row.username,
		name: row.name,
		email: row.email,
		groups: await userGroups(rt, row.user_id),
		factors: JSON.parse(row.factors),
		expiresAt: row.expires_at,
		cachedAt: now,
		touchedAt: row.last_seen_at
	};
	// Something changed while we read: answer from the fresh read, but don't cache it.
	if (st.gen === gen) {
		// Entries are re-validated after 60s anyway; keep the map from growing without bound.
		if (cache.size > 5000)
			for (const [k, v] of cache) if (now - v.cachedAt > 60_000) cache.delete(k);
		cache.set(sessionId, s);
	}
	await touchSession(rt, sessionId, s, now);
	return s;
}

function cookie(req: IncomingMessage, name: string): string | undefined {
	const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
	if (!m) return undefined;
	try {
		return decodeURIComponent(m[1]);
	} catch {
		return undefined; // malformed: treat as no cookie
	}
}

function header(req: IncomingMessage, name: string): string | undefined {
	const v = req.headers[name];
	return Array.isArray(v) ? v[0] : v;
}

export function globMatch(pattern: string, path: string): boolean {
	const re = new RegExp(
		'^' +
			pattern
				.split('*')
				.map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
				.join('.*') +
			'$'
	);
	return re.test(path);
}

export function ruleFor(rt: Runtime, host: string): ResolvedRule | undefined {
	const h = host.toLowerCase().replace(/:\d+$/, '');
	return rt.config.forwardAuth.rules.find((r) => r.host.toLowerCase() === h);
}

/** The path part of a raw request target or absolute URL, exactly as sent (not URL-parsed). */
export function rawPathOf(target: string): string {
	const noOrigin = target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*/i, '');
	const p = noOrigin.split(/[?#]/)[0];
	return p.startsWith('/') ? p : '/' + p;
}

/**
 * Original request URL as the proxy reports it, plus its path as sent. Rules match the raw
 * path: WHATWG URL parsing resolves `..` differently from proxies and backends
 * (`/api//../admin` is `/api/admin` to it, `/admin` to nginx or Go), so it can't be trusted
 * for authorisation.
 */
function originalUrl(req: IncomingMessage, nginxStyle: boolean): { url: URL; path: string } | null {
	// Never mix styles: nginx passes the client's own headers on to the auth subrequest, so on
	// the nginx endpoint (or whenever X-Original-URL is there) only X-Original-URL counts, and
	// elsewhere only the X-Forwarded-* set. `rd` is a return address, never the URL to check.
	if (nginxStyle) {
		const orig = header(req, 'x-original-url');
		if (!orig) return null;
		try {
			const u = new URL(orig);
			if (!/^https?:$/.test(u.protocol)) return null;
			return { url: u, path: rawPathOf(orig) };
		} catch {
			return null;
		}
	}
	const host = header(req, 'x-forwarded-host');
	if (!host) return null;
	const proto = header(req, 'x-forwarded-proto') ?? 'https';
	const uri = header(req, 'x-forwarded-uri') ?? '/';
	try {
		return { url: new URL(`${proto}://${host}${uri}`), path: rawPathOf(uri) };
	} catch {
		return null;
	}
}

export interface Decision {
	allow: boolean;
	status: number;
	reason?: string;
	headers?: Record<string, string>;
	userId?: string;
}

/** Resolve `.` and `..` segments and collapse repeated slashes. */
function normaliseSegments(p: string): string {
	const out: string[] = [];
	for (const seg of p.split('/')) {
		if (seg === '' || seg === '.') continue;
		if (seg === '..') out.pop();
		else out.push(seg);
	}
	return '/' + out.join('/') + (p.endsWith('/') && out.length ? '/' : '');
}

/**
 * The path as a backend is likely to see it, for rule matching: percent-escapes decoded
 * (repeatedly, so `%252F` counts too), backslashes as slashes, `;params` dropped from each
 * segment, dot segments resolved and repeated slashes collapsed. `/api/..%2Fadmin`,
 * `//admin` and `/admin;x=1` all become `/admin`.
 */
export function canonicalPath(raw: string): string {
	let p = raw.split(/[?#]/)[0] || '/';
	for (let i = 0; i < 3; i++) {
		let d: string;
		try {
			d = decodeURIComponent(p);
		} catch {
			d = p.replace(/%2f/gi, '/').replace(/%5c/gi, '\\').replace(/%2e/gi, '.');
		}
		if (d === p) break;
		p = d;
	}
	p = p.replace(/\\/g, '/');
	p = p
		.split('/')
		.map((seg) => seg.split(';')[0])
		.join('/');
	return normaliseSegments(p.startsWith('/') ? p : '/' + p);
}

/** The path only normalised (no decoding), as a proxy that doesn't decode would see it. */
function rawPath(raw: string): string {
	const p = raw.split(/[?#]/)[0] || '/';
	return normaliseSegments(p.startsWith('/') ? p : '/' + p);
}

/**
 * A rule path matches the path itself and everything below it on a segment boundary
 * (`/share` covers `/share/x`, not `/share-private`); `*` is a wildcard (`/share*` is
 * explicit about covering `/share-private`).
 */
export function pathMatches(pattern: string, path: string): boolean {
	if (pattern.includes('*')) return globMatch(pattern, path);
	const base = pattern.replace(/\/+$/, '');
	return (
		path === base ||
		path === base + '/' ||
		path.startsWith(base + '/') ||
		(base === '' && path.startsWith('/'))
	);
}

/** A path rule's groups (resolve.ts passes the YAML entry through, so accept both spellings). */
function pathGroups(p: ResolvedRule['paths'][number]): string[] | undefined {
	return p.allowedGroups ?? (p as { allowed_groups?: string[] }).allowed_groups;
}

export interface EffectiveRule {
	/** Groups allowed by the most specific matching rule. */
	groups: string[];
	/**
	 * Every set of allowed groups that applies. Paths are matched both as written and
	 * case-insensitively (backends differ), and as decoded and raw; when those pick different
	 * rules, all of them must pass and the highest level counts.
	 */
	groupSets: string[][];
	level: Level;
	bypass: boolean;
}

/**
 * Which rule applies to `path`. Bypass is strict: the decoded and the raw path must both
 * match a bypass glob as a whole (case-sensitive, no prefix matching). Protecting rules are generous: a match on
 * any spelling (decoded, raw, or case-insensitive) applies.
 */
export function effectiveRule(rule: ResolvedRule, path: string): EffectiveRule {
	const canon = canonicalPath(path);
	const raw = rawPath(path);
	if (rule.bypass.some((b) => globMatch(b, canon)) && rule.bypass.some((b) => globMatch(b, raw)))
		return { groups: [], groupSets: [], level: 'basic', bypass: true };
	const sorted = [...rule.paths].sort((a, b) => b.path.length - a.path.length);
	const pick = (p: string, lower: boolean) =>
		sorted.find((x) =>
			lower ? pathMatches(x.path.toLowerCase(), p.toLowerCase()) : pathMatches(x.path, p)
		);
	const hits = [pick(canon, false), pick(canon, true), pick(raw, false), pick(raw, true)];
	const primary = hits[0];
	const chosen = new Set(hits);
	let level: Level = primary?.level ?? rule.level;
	const groupSets: string[][] = [];
	for (const h of chosen) {
		const l = h?.level ?? rule.level;
		if (levelIndex(l) > levelIndex(level)) level = l;
		groupSets.push((h && pathGroups(h)) ?? rule.allowedGroups);
	}
	return {
		groups: (primary && pathGroups(primary)) ?? rule.allowedGroups,
		groupSets,
		level,
		bypass: false
	};
}

/** Whether someone in `groups` passes every group check of an effective rule. */
export function allowedByRule(eff: Pick<EffectiveRule, 'groupSets'>, groups: string[]): boolean {
	return eff.groupSets.every((set) => inAllowed(set, groups));
}

/**
 * A header value as UTF-8 bytes, like Authelia sends them. Node writes header strings as
 * latin1 (and refuses anything above U+00FF), so the UTF-8 bytes go in one char each.
 * Control characters are dropped so nothing can split a header.
 */
export function headerValue(v: string): string {
	// eslint-disable-next-line no-control-regex
	return Buffer.from(v.replace(/[\x00-\x1f\x7f]/g, ''), 'utf8').toString('latin1');
}

export function identityHeaders(
	rule: ResolvedRule,
	s: { userId: string; username: string; name: string; email: string | null; groups: string[] }
) {
	return {
		'Remote-User': headerValue(rule.userHeader === 'uuid' ? s.userId : s.username),
		'Remote-Groups': headerValue(s.groups.join(',')),
		'Remote-Email': headerValue(s.email ?? ''),
		'Remote-Name': headerValue(s.name),
		'Remote-User-Id': headerValue(s.userId)
	};
}

interface BasicUser {
	id: string;
	username: string;
	name: string;
	email: string | null;
}

interface BasicCache {
	ok: Map<string, { user: BasicUser; at: number }>;
	inflight: Map<string, Promise<BasicUser | null | 'wait'>>;
}

const BASIC_TTL = 60_000;

/** Successful app-password checks, briefly (WebDAV clients send a burst of requests). */
function basicCache(rt: Runtime): BasicCache {
	return rt.feature('fa.basic', () => {
		const st: BasicCache = { ok: new Map(), inflight: new Map() };
		rt.bus.subscribe((e) => {
			if (e.type === 'config-changed') st.ok.clear();
			else if (
				e.type === 'security-changed' ||
				e.type === 'user-changed' ||
				e.type === 'signed-out'
			) {
				for (const [k, v] of st.ok) if (v.user.id === e.userId) st.ok.delete(k);
			}
		});
		return st;
	});
}

/**
 * Who a Basic login is, or null (wrong) / 'wait' (backing off). The backoff is per account
 * and address: app passwords are long random strings, so that stops guessing, and nobody can
 * lock someone out from elsewhere. Only real failures count, so a burst of correct requests
 * never trips it, and identical checks in flight share one lookup.
 */
async function basicAuthUser(
	rt: Runtime,
	login: string,
	pw: string,
	appKey: string,
	ip: string
): Promise<BasicUser | null | 'wait'> {
	const st = basicCache(rt);
	const key = sha256(`${login.toLowerCase()}\0${appKey}\0${pw}`);
	const now = Date.now();
	const hit = st.ok.get(key);
	if (hit && now - hit.at < BASIC_TTL) return hit.user;
	if (hit) st.ok.delete(key);
	const pending = st.inflight.get(key);
	if (pending) return pending;
	const p = (async (): Promise<BasicUser | null | 'wait'> => {
		const account = `${login.toLowerCase()}@${ip}`;
		const limit = await rlCheck(rt, 'basic', account, ip);
		if (limit.waitMs > 0) return 'wait';
		const user = await findUserByLogin(rt, login);
		const ok = user && !user.disabled_at && (await verifyAppPassword(rt, user.id, appKey, pw));
		if (!ok || !user) {
			await rlFail(rt, 'basic', account, ip);
			return null;
		}
		await rlSucceed(rt, 'basic', account, ip);
		const u: BasicUser = {
			id: user.id,
			username: user.username,
			name: user.name,
			email: user.email
		};
		if (st.ok.size > 5000) for (const [k, v] of st.ok) if (now - v.at > BASIC_TTL) st.ok.delete(k);
		st.ok.set(key, { user: u, at: Date.now() });
		return u;
	})().finally(() => st.inflight.delete(key));
	st.inflight.set(key, p);
	return p;
}

export async function handleVerify(
	rt: Runtime,
	req: IncomingMessage,
	res: ServerResponse,
	ip: string,
	/** The peer is a trusted proxy (server.trusted_proxies). Anyone else is refused. */
	trustedPeer: boolean
) {
	const url = new URL(req.url ?? '/verify', 'http://x');
	const nginxStyle =
		url.pathname === '/verify/nginx' ||
		url.searchParams.get('mode') === 'nginx' ||
		!!header(req, 'x-original-url');
	const send = (d: Decision, location?: string) => {
		verifies.inc({ result: d.allow ? 'allow' : (d.reason ?? 'deny') });
		const h: Record<string, string> = { 'cache-control': 'no-store', ...(d.headers ?? {}) };
		if (location && !nginxStyle) {
			res.writeHead(302, { ...h, location });
			res.end();
			return;
		}
		if (location) h['x-idp-redirect'] = location;
		res.writeHead(d.status, h);
		res.end(d.allow ? '' : (d.reason ?? 'denied'));
	};
	// Fail closed: only a trusted proxy may describe the request it is asking about.
	if (!trustedPeer) return send({ allow: false, status: 400, reason: 'not from a trusted proxy' });
	const orig = originalUrl(req, nginxStyle);
	const target = orig?.url ?? null;
	if (!target) return send({ allow: false, status: 400, reason: 'missing original url' });
	const rule = ruleFor(rt, target.hostname);
	if (!rule) return send({ allow: false, status: 403, reason: 'no rule for host' });
	const eff = effectiveRule(rule, orig!.path);
	if (eff.bypass) return send({ allow: true, status: 200 });
	const signIn = `${faStartBase(rt, target.hostname)}/fa/start?rd=${encodeURIComponent(target.href)}`;
	const wantsHtml =
		(header(req, 'accept') ?? '').includes('text/html') &&
		(header(req, 'x-forwarded-method') ?? 'GET').toUpperCase() === 'GET';

	// HTTP basic auth with an app password (WebDAV-style clients).
	const authz = header(req, 'authorization');
	if (rule.basicAuth && authz?.startsWith('Basic ')) {
		const decoded = Buffer.from(authz.slice(6), 'base64').toString('utf8');
		const i = decoded.indexOf(':');
		const login = i < 0 ? decoded : decoded.slice(0, i);
		const pw = i < 0 ? '' : decoded.slice(i + 1);
		const appKey = rule.client ?? `fa:${rule.host}`;
		const user = await basicAuthUser(rt, login, pw, appKey, ip);
		if (user === 'wait') return send({ allow: false, status: 429, reason: 'slow down' });
		if (!user)
			return send({
				allow: false,
				status: 401,
				reason: 'bad credentials',
				headers: {
					'www-authenticate': headerValue(`Basic realm="${rule.name.replace(/["\\]/g, '')}"`)
				}
			});
		const groups = await userGroups(rt, user.id);
		if (!allowedByRule(eff, groups))
			return send({ allow: false, status: 403, reason: 'no access' });
		if (eff.level !== 'basic') return send({ allow: false, status: 403, reason: 'level' });
		return send({
			allow: true,
			status: 200,
			headers: identityHeaders(rule, {
				userId: user.id,
				username: user.username,
				name: user.name,
				email: user.email,
				groups
			})
		});
	}

	const token = cookie(req, FA_COOKIE);
	const payload = token ? verifyToken<{ s: string }>(rt.keys, 'fa', token) : null;
	const s = payload ? await sessionFor(rt, payload.s) : null;
	if (!s)
		return send(
			{ allow: false, status: 401, reason: 'signed out' },
			wantsHtml || nginxStyle ? signIn : undefined
		);
	if (!allowedByRule(eff, s.groups)) {
		return send(
			{ allow: false, status: 403, reason: 'no access' },
			wantsHtml
				? `${rt.config.url}/no-access?app=${encodeURIComponent('fa:' + rule.host)}`
				: undefined
		);
	}
	if (!requirementMet(rt.config, s.factors, { level: eff.level, maxAge: rule.maxAgeMs })) {
		return send(
			{ allow: false, status: 401, reason: 'step up' },
			wantsHtml || nginxStyle ? signIn : undefined
		);
	}
	return send({ allow: true, status: 200, headers: identityHeaders(rule, s), userId: s.userId });
}

/** The idp host that can set cookies for the domain of `host`. */
export function faStartBase(rt: Runtime, host: string): string {
	const d = rt.config.forwardAuth.domains.find(
		(x) => host === x.domain || host.endsWith('.' + x.domain)
	);
	const main = new URL(rt.config.url);
	if (!d || d.host === main.hostname) return rt.config.url;
	return `${main.protocol}//${d.host}`;
}

/** Validate an `rd` target: portal origin or a configured client / forward-auth host. */
export function safeReturnTo(rt: Runtime, rd: string | null | undefined): string | null {
	if (!rd) return null;
	try {
		const base = new URL(rt.config.url);
		const u = new URL(rd, base);
		if (!/^https?:$/.test(u.protocol)) return null;
		// A same-origin path never starts with `//` or `/\` (a protocol-relative URL elsewhere).
		if (u.origin === base.origin)
			return '/' + u.pathname.replace(/^[/\\]+/, '') + u.search + u.hash;
		// Whole origins (scheme, host and port), not just host names.
		const origins = new Set<string>();
		const add = (x: string | null | undefined) => {
			try {
				if (x) origins.add(new URL(x).origin);
			} catch {
				/* skip */
			}
		};
		// Forward-auth hosts are bare names: the portal's scheme (either one in dev over http), on
		// the default port or the portal's own (one proxy usually serves them all on one port).
		const schemes = base.protocol === 'https:' ? ['https:'] : ['https:', 'http:'];
		const ports = base.port ? ['', `:${base.port}`] : [''];
		const hosts = [
			...rt.config.forwardAuth.rules.map((r) => r.host),
			...rt.config.forwardAuth.domains.map((d) => d.host)
		];
		for (const h of hosts) for (const sc of schemes) for (const p of ports) add(`${sc}//${h}${p}`);
		for (const c of rt.config.clients.values())
			for (const x of [c.url, ...c.redirectUris, ...c.postLogoutRedirectUris]) add(x);
		return origins.has(u.origin) ? u.href : null;
	} catch {
		return null;
	}
}

export function sessionIdFromToken(token: string) {
	return sha256(token);
}
