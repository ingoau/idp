// The handoff between the old and new address, in three hops:
//   new  GET  /migrate/begin   → sets a state cookie, sends the browser to the old host
//   old  GET  /migrate/start   → signed in there? mint a one-time code bound to that state and
//                                auto-POST it back
//   new  POST /migrate/handoff → state cookie must match; the code is redeemed once (≤ 60 s)
//                                and the person is signed in on the new host
// The POST is cross-site, which SvelteKit's CSRF check rejects in production, so the raw HTTP
// layer handles it (`handoffRaw`); the SvelteKit endpoint covers dev and anything else.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Runtime } from '../runtime.ts';
import { createSession, sessionCookieName } from '../auth/sessions.ts';
import { audit } from '../services/audit.ts';
import { randomId } from '../crypto.ts';
import {
	migrationInfo,
	originOf,
	redeemHandoffWithFactors,
	roleOf,
	STATE_COOKIE
} from './index.ts';

export const HANDOFF_PATH = '/migrate/handoff';
export const AFTER_HANDOFF = '/migrate/passkey';

export function newState(): string {
	return randomId(18);
}

/** Browsers treat these as secure contexts over plain http, so they accept Secure cookies there. */
function localhostName(u: URL): boolean {
	const h = u.hostname;
	return (
		h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h)
	);
}

/**
 * Cookie attributes for the state cookie: it has to survive the cross-site POST from the old
 * host, which only `SameSite=None; Secure` does. Plain http is only usable with localhost names
 * (local testing); elsewhere it falls back to Lax, which works when both hosts are same-site.
 */
export function stateCookieOptions(rt: Runtime) {
	const u = new URL(migrationInfo(rt.config).newUrl ?? rt.config.url);
	const secure = u.protocol === 'https:' || localhostName(u);
	return {
		path: '/migrate',
		httpOnly: true,
		secure,
		sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
		maxAge: 600
	};
}

export async function completeHandoff(
	rt: Runtime,
	input: {
		origin: string;
		code: string;
		state: string;
		cookieState: string | null | undefined;
		ip: string | null;
		userAgent: string | null;
	}
): Promise<{ token: string; userId: string } | { error: string }> {
	if (roleOf(rt.config, input.origin) !== 'new') return { error: 'wrong-host' };
	if (!input.cookieState || input.cookieState !== input.state) return { error: 'state' };
	const r = await redeemHandoffWithFactors(rt, input.code, input.state);
	if (!r) return { error: 'expired' };
	const userId = r.userId;
	// The old session's factors (and their times) carry over: the same level, never more.
	const { token } = await createSession(rt, userId, r.factors, {
		ip: input.ip,
		userAgent: input.userAgent,
		remember: true
	});
	await audit(rt, {
		action: 'migration.handoff',
		actor: { id: userId, name: null, ip: input.ip, userAgent: input.userAgent, via: 'sign-in' },
		target: { type: 'user', id: userId }
	});
	return { token, userId };
}

export function sessionCookieHeader(rt: Runtime, token: string): string {
	const secure = rt.config.url.startsWith('https://');
	return [
		`${sessionCookieName(rt)}=${encodeURIComponent(token)}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		`Max-Age=${Math.floor(rt.config.sessions.absoluteMs / 1000)}`,
		...(secure ? ['Secure'] : [])
	].join('; ');
}

function readCookie(header: string | undefined, name: string): string | null {
	const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(header ?? '');
	return m ? decodeURIComponent(m[1]) : null;
}

async function readForm(req: IncomingMessage, limit = 4096): Promise<URLSearchParams> {
	let body = '';
	for await (const chunk of req) {
		body += chunk;
		if (body.length > limit) break;
	}
	return new URLSearchParams(body);
}

/** For the raw HTTP layer: `if (await handoffRaw(rt, req, res, ip, origin)) return true;` */
export async function handoffRaw(
	rt: Runtime,
	req: IncomingMessage,
	res: ServerResponse,
	ip: string | null,
	/** The configured origin the request was made to (see util/origin.ts). */
	origin: string
): Promise<boolean> {
	const url = new URL(req.url ?? '/', 'http://x');
	if (url.pathname !== HANDOFF_PATH || req.method !== 'POST') return false;
	const form = await readForm(req);
	const r = await completeHandoff(rt, {
		origin: originOf(origin),
		code: form.get('code') ?? '',
		state: form.get('state') ?? '',
		cookieState: readCookie(req.headers.cookie, STATE_COOKIE),
		ip,
		userAgent: req.headers['user-agent'] ?? null
	});
	const o = stateCookieOptions(rt);
	const clear = `${STATE_COOKIE}=; Path=${o.path}; Max-Age=0; HttpOnly${o.secure ? '; Secure; SameSite=None' : '; SameSite=Lax'}`;
	const headers: Record<string, string | string[]> = {
		location: 'error' in r ? `${AFTER_HANDOFF}?e=${r.error}` : AFTER_HANDOFF,
		'cache-control': 'no-store'
	};
	headers['set-cookie'] = 'error' in r ? [clear] : [clear, sessionCookieHeader(rt, r.token)];
	res.writeHead(303, headers);
	res.end();
	return true;
}

const GRACE_ALLOWED = [
	/^\/migrate(\/|$)/,
	/^\/\.well-known\/webauthn$/,
	/^\/_app\//,
	/^\/health$/,
	/^\/favicon/,
	/^\/robots\.txt$/,
	/^\/schema\//,
	/^\/icons\//,
	// Apps' server-to-server calls keep working on the old address until cutover completes:
	// token (incl. refresh, revocation, introspection), userinfo, keys and discovery. They
	// can't follow a redirect for a POST, and they have no browser to hand off.
	/^\/oidc\/token(\/|$)/,
	/^\/oidc\/me$/,
	/^\/oidc\/jwks$/,
	/^\/\.well-known\/openid-configuration$/,
	/^\/\.well-known\/oauth-authorization-server$/,
	/^\/verify(\/|$)/
];

/**
 * Grace phase: for browsers the old host only serves handoffs; everything else goes to the
 * same path on the new address. Apps' back-channel endpoints (token, userinfo, jwks,
 * discovery) and forward auth stay served there until the move completes. Returns the redirect target, or null to carry on.
 */
export function graceRedirect(rt: Runtime, origin: string, pathAndQuery: string): string | null {
	const info = migrationInfo(rt.config);
	if (info.phase !== 'grace' || roleOf(rt.config, origin) !== 'old') return null;
	const p = pathAndQuery.split('?')[0];
	if (GRACE_ALLOWED.some((re) => re.test(p))) return null;
	return `${rt.config.url}${pathAndQuery}`;
}
