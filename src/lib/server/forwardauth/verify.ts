// /verify for Caddy, Traefik, nginx and Nginx Proxy Manager. Answers from an in-memory
// cache that the event bus invalidates, because the proxy calls it on every request.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Runtime } from '../runtime.ts';
import type { ResolvedRule } from '../config/resolve.ts';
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
}

export function faCache(rt: Runtime) {
	return rt.feature('fa.cache', () => {
		const m = new Map<string, CachedSession>();
		rt.bus.subscribe((e) => {
			if (e.type === 'signed-out') {
				if (e.sessionIds) e.sessionIds.forEach((id) => m.delete(id));
				else for (const [k, v] of m) if (v.userId === e.userId) m.delete(k);
			} else if (
				e.type === 'membership-changed' ||
				e.type === 'apps-changed' ||
				e.type === 'user-changed' ||
				e.type === 'security-changed'
			) {
				const ids = 'userIds' in e ? e.userIds : 'userId' in e ? [e.userId] : undefined;
				if (!ids) m.clear();
				else for (const [k, v] of m) if (ids.includes(v.userId)) m.delete(k);
			} else if (e.type === 'config-changed') m.clear();
		});
		return m;
	});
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
	const cache = faCache(rt);
	const hit = cache.get(sessionId);
	if (hit && Date.now() - hit.cachedAt < 60_000) return hit;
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
		cachedAt: now
	};
	cache.set(sessionId, s);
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

export function effectiveRule(
	rule: ResolvedRule,
	path: string
): { groups: string[]; level: Level; bypass: boolean } {
	if (rule.bypass.some((b) => globMatch(b, path)))
		return { groups: [], level: 'basic', bypass: true };
	const p = [...rule.paths]
		.sort((a, b) => b.path.length - a.path.length)
		.find((x) => globMatch(x.path, path) || path.startsWith(x.path.replace(/\*$/, '')));
	return {
		groups: p?.allowedGroups ?? rule.allowedGroups,
		level: p?.level ?? rule.level,
		bypass: false
	};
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
		const limit = await rlCheck(rt, 'basic', login, ip);
		if (limit.waitMs > 0) return send({ allow: false, status: 429, reason: 'slow down' });
		const user = await findUserByLogin(rt, login);
		const appKey = rule.client ?? `fa:${rule.host}`;
		const ok =
			user && !user.disabled_at && (await verifyAppPassword(rt, user.id, appKey, pw.join(':')));
		if (!ok || !user) {
			await rlFail(rt, 'basic', login, ip);
			return send({
				allow: false,
				status: 401,
				reason: 'bad credentials',
				headers: { 'www-authenticate': `Basic realm="${rule.name}"` }
			});
		}
		await rlSucceed(rt, 'basic', login, ip);
		const groups = await userGroups(rt, user.id);
		if (!inAllowed(eff.groups, groups))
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
	if (!inAllowed(eff.groups, s.groups)) {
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
		if (u.origin === base.origin) return u.pathname + u.search + u.hash;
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
