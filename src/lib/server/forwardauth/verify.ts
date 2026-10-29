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
import {
	reserve as rlReserve,
	failReserved as rlFailReserved,
	succeed as rlSucceed
} from '../auth/ratelimit.ts';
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
			if (e.type === 'signed-out') {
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
	await rt.db.updateTable('users').set({ last_seen_at: now }).where('id', '=', s.userId).execute();
}

/** Token for the forward-auth cookie, tied to a portal session. */
export function faToken(rt: Runtime, sessionId: string): string {
	return signToken(rt.keys, 'fa', { s: sessionId }, FA_TTL);
}

interface FaHandoff {
	token: string;
	rd: string;
	bind: string;
	expires: number;
}

const HANDOFF_TTL = 60_000;

function handoffs(rt: Runtime) {
	return rt.feature('fa.handoffs', () => new Map<string, FaHandoff>());
}

function bindingOf(meta: { ip: string; userAgent: string | null }) {
	return sha256(`${meta.ip}\n${meta.userAgent ?? ''}`);
}

/**
 * A single-use code (60s) that lets idp's host under another domain set the forward-auth
 * cookie there. The cookie value itself never travels in a URL; the code only works once,
 * from the same address and browser that finished signing in.
 */
export function faHandoff(
	rt: Runtime,
	token: string,
	rd: string,
	meta: { ip: string; userAgent: string | null }
): string {
	const m = handoffs(rt);
	const now = Date.now();
	for (const [k, v] of m) if (v.expires < now) m.delete(k);
	const code = randomId(24);
	m.set(code, { token, rd, bind: bindingOf(meta), expires: now + HANDOFF_TTL });
	return code;
}

/** Redeem a handoff code (once). */
export function takeFaHandoff(
	rt: Runtime,
	code: string,
	meta: { ip: string; userAgent: string | null }
): { token: string; rd: string } | null {
	const m = handoffs(rt);
	const h = m.get(code);
	m.delete(code);
	if (!h || h.expires < Date.now() || h.bind !== bindingOf(meta)) return null;
	return { token: h.token, rd: h.rd };
}

export function faCookieHeader(rt: Runtime, token: string, domain: string): string {
	const secure = rt.config.url.startsWith('https://');
	return `${FA_COOKIE}=${token}; Domain=${domain}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${FA_TTL / 1000}${secure ? '; Secure' : ''}`;
}

async function sessionFor(rt: Runtime, sessionId: string): Promise<CachedSession | null> {
	const st = faCacheState(rt);
	const cache = st.m;
	const hit = cache.get(sessionId);
	if (hit && Date.now() - hit.cachedAt < 60_000) {
		await touchSession(rt, sessionId, hit, Date.now());
		return hit;
	}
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
	return m ? decodeURIComponent(m[1]) : undefined;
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

/** Original request URL as the proxy reports it. */
function originalUrl(req: IncomingMessage, url: URL): URL | null {
	const rd = url.searchParams.get('rd') ?? undefined;
	const orig = header(req, 'x-original-url') ?? undefined;
	const host = header(req, 'x-forwarded-host');
	if (host) {
		const proto = header(req, 'x-forwarded-proto') ?? 'https';
		const uri = header(req, 'x-forwarded-uri') ?? '/';
		try {
			return new URL(`${proto}://${host}${uri}`);
		} catch {
			return null;
		}
	}
	for (const u of [orig, rd]) {
		if (!u) continue;
		try {
			return new URL(u);
		} catch {
			/* next */
		}
	}
	return null;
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

function identityHeaders(
	rule: ResolvedRule,
	s: { userId: string; username: string; name: string; email: string | null; groups: string[] }
) {
	return {
		'Remote-User': rule.userHeader === 'uuid' ? s.userId : s.username,
		'Remote-Groups': s.groups.join(','),
		'Remote-Email': s.email ?? '',
		'Remote-Name': s.name,
		'Remote-User-Id': s.userId
	};
}

export async function handleVerify(
	rt: Runtime,
	req: IncomingMessage,
	res: ServerResponse,
	ip: string
) {
	const url = new URL(req.url ?? '/verify', 'http://x');
	const nginxStyle =
		url.pathname === '/verify/nginx' ||
		url.searchParams.get('mode') === 'nginx' ||
		!!header(req, 'x-original-url');
	const target = originalUrl(req, url);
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
	if (!target) return send({ allow: false, status: 400, reason: 'missing original url' });
	const rule = ruleFor(rt, target.hostname);
	if (!rule) return send({ allow: false, status: 403, reason: 'no rule for host' });
	const eff = effectiveRule(rule, target.pathname);
	if (eff.bypass) return send({ allow: true, status: 200 });
	const signIn = `${faStartBase(rt, target.hostname)}/fa/start?rd=${encodeURIComponent(target.href)}`;
	const wantsHtml =
		(header(req, 'accept') ?? '').includes('text/html') &&
		(header(req, 'x-forwarded-method') ?? 'GET').toUpperCase() === 'GET';

	// HTTP basic auth with an app password (WebDAV-style clients).
	const authz = header(req, 'authorization');
	if (rule.basicAuth && authz?.startsWith('Basic ')) {
		const [login, ...pw] = Buffer.from(authz.slice(6), 'base64').toString('utf8').split(':');
		const limit = await rlReserve(rt, 'basic', login, ip);
		if (!limit.ok) return send({ allow: false, status: 429, reason: 'slow down' });
		const user = await findUserByLogin(rt, login);
		const appKey = rule.client ?? `fa:${rule.host}`;
		const ok =
			user && !user.disabled_at && (await verifyAppPassword(rt, user.id, appKey, pw.join(':')));
		if (!ok || !user) {
			await rlFailReserved(rt, 'basic', login, ip);
			return send({
				allow: false,
				status: 401,
				reason: 'bad credentials',
				headers: { 'www-authenticate': `Basic realm="${rule.name}"` }
			});
		}
		await rlSucceed(rt, 'basic', login, ip);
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
		const hosts = new Set<string>();
		for (const r of rt.config.forwardAuth.rules) hosts.add(r.host.toLowerCase());
		for (const c of rt.config.clients.values()) {
			for (const x of [c.url, ...c.redirectUris, ...c.postLogoutRedirectUris]) {
				try {
					if (x) hosts.add(new URL(x).hostname.toLowerCase());
				} catch {
					/* skip */
				}
			}
		}
		for (const d of rt.config.forwardAuth.domains) hosts.add(d.host.toLowerCase());
		return hosts.has(u.hostname.toLowerCase()) ? u.href : null;
	} catch {
		return null;
	}
}

export function sessionIdFromToken(token: string) {
	return sha256(token);
}
