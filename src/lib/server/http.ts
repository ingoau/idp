// The thin layer in front of SvelteKit: protocol paths go to oidc-provider, /verify to the
// forward-auth handler, health and metrics are answered here, and everything else falls
// through to SvelteKit. It also decides which forwarding headers to believe.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Runtime } from './runtime.ts';
import { blockList, clientAddress, isTrusted, type ClientAddress } from './util/net.ts';
import { selectOrigin, type OriginChoice } from './util/origin.ts';
import { isOidcPath, oidc } from './oidc/provider.ts';
import { handleVerify } from './forwardauth/verify.ts';
import { metricsText, observeRequest } from './metrics.ts';
import { handoffRaw, graceRedirect } from './migration/handoff.ts';

export const INTERNAL = {
	ip: 'x-idp-client-ip',
	interaction: 'x-idp-interaction',
	interactionError: 'x-idp-interaction-error',
	untrusted: 'x-idp-untrusted-forward',
	/** The configured origin this request was made to; adapter-node reads these (server/index.js). */
	proto: 'x-idp-proto',
	host: 'x-idp-host'
};

export interface InteractionResultEntry {
	result: Record<string, unknown>;
	expires: number;
}

export function interactionDetailsStore(rt: Runtime) {
	return rt.feature(
		'interaction.details',
		() => new Map<string, { details: unknown; at: number }>()
	);
}
export function interactionResults(rt: Runtime) {
	return rt.feature('interaction.results', () => new Map<string, InteractionResultEntry>());
}

function trusted(rt: Runtime) {
	const cache = rt.feature('http.trusted', () => ({ key: '', bl: blockList([]) }));
	const key = rt.config.trustedProxies.join(',');
	if (cache.key !== key) {
		cache.bl = blockList(rt.config.trustedProxies);
		cache.key = key;
	}
	return cache.bl;
}

export interface UntrustedForward {
	peer: string;
	count: number;
	firstAt: number;
	lastAt: number;
	/** Which header gave it away. */
	header: string;
}

function untrustedState(rt: Runtime) {
	return rt.feature('http.untrustedForward', () => ({
		last: null as UntrustedForward | null,
		warned: new Set<string>()
	}));
}

function noteUntrusted(rt: Runtime, req: IncomingMessage, addr: ClientAddress, what?: string) {
	const st = untrustedState(rt);
	const now = Date.now();
	const header =
		what ??
		(req.headers['x-forwarded-for']
			? 'X-Forwarded-For'
			: req.headers['forwarded']
				? 'Forwarded'
				: (rt.config.clientIpHeader ?? 'a forwarding header'));
	if (st.last?.peer === addr.peer) {
		st.last.count++;
		st.last.lastAt = now;
		st.last.header = header;
	} else st.last = { peer: addr.peer, count: 1, firstAt: now, lastAt: now, header };
	// One line per peer (bounded), so a misconfigured proxy doesn't flood the log.
	if (!st.warned.has(addr.peer) && st.warned.size < 32) {
		st.warned.add(addr.peer);
		const s = trustSuggestion(addr.peer);
		rt.log.warn(
			{ peer: addr.peer, header },
			`${header} arrived from ${addr.peer}, which isn't in server.trusted_proxies, so it was ${what ? 'refused' : `ignored (client IPs will show as ${addr.peer})`}. If that's your reverse proxy, add: trusted_proxies: [${s.entry}]${s.wider ? ` (or ${s.wider.entry}: ${s.wider.why})` : ''}`
		);
	}
}

/** What to paste into server.trusted_proxies for a proxy at `peer`. */
export function trustSuggestion(peer: string): {
	entry: string;
	snippet: string;
	wider?: { entry: string; why: string };
} {
	const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(peer);
	let entry = peer || '172.18.0.5';
	let wider: { entry: string; why: string } | undefined;
	if (peer === '::1' || (v4 && v4[1] === '127')) {
		entry = 'loopback';
	} else if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		if (a === 172 && b >= 16 && b <= 31)
			wider = {
				entry: `172.${b}.0.0/16`,
				why: 'the whole Docker network, if the proxy is a container that may get a new address'
			};
		else if (a === 10 || (a === 192 && b === 168))
			wider = { entry: `${v4[1]}.${v4[2]}.${v4[3]}.0/24`, why: 'its /24, if its address changes' };
	}
	return { entry, snippet: `server:\n  trusted_proxies: [${entry}]`, wider };
}

/** The last untrusted peer that sent forwarding headers, unless it's trusted by now. */
export function untrustedForward(
	rt: Runtime
): (UntrustedForward & ReturnType<typeof trustSuggestion>) | null {
	const last = untrustedState(rt).last;
	if (!last || isTrusted(trusted(rt), last.peer)) return null;
	return { ...last, ...trustSuggestion(last.peer) };
}

function path0(req: IncomingMessage): string {
	return (req.url ?? '/').split('?')[0];
}

/** Returns true when the request was handled here. */
export async function handleRaw(
	rt: Runtime,
	req: IncomingMessage,
	res: ServerResponse
): Promise<boolean> {
	const start = performance.now();
	// Never accept our internal headers from outside.
	for (const h of Object.values(INTERNAL)) delete req.headers[h];
	const addr = clientAddress(req, trusted(rt), rt.config.clientIpHeader);
	// Scheme and host come from config; headers only pick which configured address was used.
	const dev = !!rt.opts?.dev;
	const origin: OriginChoice = selectOrigin(
		rt.config,
		{
			host: req.headers.host,
			forwardedHost: addr.viaProxy ? req.headers['x-forwarded-host'] : undefined,
			forwardedProto: addr.viaProxy ? req.headers['x-forwarded-proto'] : undefined
		},
		{ lenient: dev }
	);
	const isVerify = path0(req) === '/verify' || path0(req).startsWith('/verify/');
	if (addr.untrustedHeaders) {
		req.headers[INTERNAL.untrusted] = '1';
		if (!isVerify) noteUntrusted(rt, req, addr);
	}
	if (!addr.viaProxy) {
		// Nothing an untrusted peer says about "the original request" is believed, including
		// what forward auth would otherwise read (X-Original-URL, X-Forwarded-Uri/-Method).
		for (const h of [
			'x-forwarded-proto',
			'x-forwarded-host',
			'x-forwarded-for',
			'x-forwarded-uri',
			'x-forwarded-method',
			'x-original-url',
			'x-original-method',
			'forwarded'
		])
			delete req.headers[h];
	}
	req.headers[INTERNAL.proto] = origin.proto;
	req.headers[INTERNAL.host] = origin.host;
	// The dev server builds the URL from Host (and its own http scheme).
	if (dev) req.headers.host = origin.host;
	req.headers[INTERNAL.ip] = addr.ip;
	rt.feature('http.lastAddress', () => ({ value: addr })).value = addr;

	const url = new URL(req.url ?? '/', 'http://x');
	const path = url.pathname;
	res.on('finish', () => observeRequest(path, res.statusCode, performance.now() - start));

	if (path === '/health') {
		res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
		res.end(
			JSON.stringify({
				status: 'ok',
				config: rt.configs.latest?.ok !== false ? 'ok' : 'last-good',
				version: rt.version
			})
		);
		return true;
	}
	if (path === '/metrics') {
		if (!rt.config.ops.metrics) return false;
		res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
		res.end(await metricsText(rt));
		return true;
	}
	// Forward auth first: proxies call it on whatever idp address they were given, and a
	// domain move must not turn their checks into redirects.
	if (path === '/verify' || path.startsWith('/verify/')) {
		if (!addr.viaProxy) noteUntrusted(rt, req, addr, 'A forward-auth check (/verify)');
		await handleVerify(rt, req, res, addr.ip, addr.viaProxy);
		return true;
	}
	// Domain migration: the old host serves only handoffs (and app back-channel APIs) during
	// the grace phase.
	if (await handoffRaw(rt, req, res, addr.ip, origin.origin)) return true;
	{
		const to = origin.matched ? graceRedirect(rt, origin.origin, req.url ?? '/') : null;
		if (to) {
			res.writeHead(303, { location: to });
			res.end();
			return true;
		}
	}
	// Past /verify (which reads the proxy's description of the app request), everything sees
	// the configured origin: oidc-provider (koa, proxy mode) reads these two.
	req.headers['x-forwarded-proto'] = origin.proto;
	req.headers['x-forwarded-host'] = origin.host;
	const o = oidc(rt);
	if (!o) return false;
	if (isOidcPath(path)) {
		if (path === '/oidc/logout/confirm' && req.method === 'POST') {
			// RP-initiated logout also ends the idp session (and tells the other apps), but only
			// once oidc-provider has finished with its own session: it needs the logout state
			// stored there, and it notifies the apps in it itself.
			const uid = await oidcSessionUid(o.provider, req);
			await o.callback(req, res);
			const to = String(res.getHeader('location') ?? '');
			if (res.statusCode < 400 && !to.startsWith('/error')) await endOwnSession(rt, req, uid);
			return true;
		}
		await o.callback(req, res);
		return true;
	}
	// `/__data.json` is SvelteKit's client-side data request for the same page.
	const m = /^\/interaction\/([A-Za-z0-9_-]+)(\/finish|\/abort|\/__data\.json)?$/.exec(path);
	if (m) {
		const uid = m[1];
		let details: Awaited<ReturnType<typeof o.provider.interactionDetails>>;
		try {
			details = await o.provider.interactionDetails(req, res);
			if (details.uid !== uid) throw new Error('uid mismatch');
		} catch {
			req.headers[INTERNAL.interactionError] = 'expired';
			return false; // SvelteKit shows a friendly "start again" page
		}
		if (m[2] === '/finish') {
			const pending = interactionResults(rt).get(uid);
			interactionResults(rt).delete(uid);
			if (!pending || pending.expires < Date.now()) {
				res.writeHead(303, { location: `/interaction/${uid}` });
				res.end();
				return true;
			}
			await o.provider.interactionFinished(req, res, pending.result, {
				mergeWithLastSubmission: false
			});
			return true;
		}
		if (m[2] === '/abort') {
			await o.provider.interactionFinished(
				req,
				res,
				{ error: 'access_denied', error_description: 'The user cancelled the sign-in' },
				{ mergeWithLastSubmission: false }
			);
			return true;
		}
		const store = interactionDetailsStore(rt);
		const now = Date.now();
		for (const [k, v] of store) if (now - v.at > 3600e3) store.delete(k);
		store.set(uid, { details, at: now });
		req.headers[INTERNAL.interaction] = `${rt.internalNonce}.${uid}`;
		return false;
	}
	if (path === '/.well-known/webauthn') {
		// Related origins, so passkeys made for the old address keep working after a move.
		const c = rt.config;
		const origins = [c.url, c.nextUrl, ...c.previousUrls]
			.filter(Boolean)
			.map((u) => new URL(u!).origin);
		res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
		res.end(JSON.stringify({ origins }));
		return true;
	}
	return false;
}

async function oidcSessionUid(
	provider: NonNullable<ReturnType<typeof oidc>>['provider'],
	req: IncomingMessage
): Promise<string | null> {
	const m = /(?:^|;\s*)_idp_oidc_session=([^;]+)/.exec(req.headers.cookie ?? '');
	if (!m) return null;
	try {
		return (await provider.Session.find(decodeURIComponent(m[1])))?.uid ?? null;
	} catch {
		return null;
	}
}

async function endOwnSession(rt: Runtime, req: IncomingMessage, oidcSession: string | null) {
	const m = /(?:^|;\s*)(?:__Host-)?idp_session=([^;]+)/.exec(req.headers.cookie ?? '');
	if (!m) return;
	const { sha256 } = await import('./crypto.ts');
	const { revokeSession } = await import('./auth/sessions.ts');
	const id = sha256(decodeURIComponent(m[1]));
	// Apps in the provider's session were already sent their logout token.
	if (oidcSession)
		await rt.db
			.deleteFrom('client_logins')
			.where('session_id', '=', id)
			.where('oidc_session', '=', oidcSession)
			.execute();
	await revokeSession(rt, id, 'signed out from an app');
}
