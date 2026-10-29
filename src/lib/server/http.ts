// The thin layer in front of SvelteKit: protocol paths go to oidc-provider, /verify to the
// forward-auth handler, health and metrics are answered here, and everything else falls
// through to SvelteKit. It also decides which forwarding headers to believe.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Runtime } from './runtime.ts';
import { blockList, clientAddress } from './util/net.ts';
import { isOidcPath, oidc } from './oidc/provider.ts';
import { handleVerify } from './forwardauth/verify.ts';
import { metricsText, observeRequest } from './metrics.ts';
import { handoffRaw, graceRedirect } from './migration/handoff.ts';

export const INTERNAL = {
	ip: 'x-idp-client-ip',
	interaction: 'x-idp-interaction',
	interactionError: 'x-idp-interaction-error',
	untrusted: 'x-idp-untrusted-forward'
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
	if (!addr.viaProxy) {
		delete req.headers['x-forwarded-proto'];
		delete req.headers['x-forwarded-host'];
		delete req.headers['x-forwarded-for'];
		delete req.headers['forwarded'];
	}
	// We listen on plain HTTP; without a (trusted) proxy saying otherwise, that's the scheme.
	if (!req.headers['x-forwarded-proto']) req.headers['x-forwarded-proto'] = 'http';
	req.headers[INTERNAL.ip] = addr.ip;
	if (addr.untrustedHeaders) req.headers[INTERNAL.untrusted] = '1';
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
	// Domain migration: the old host serves only handoffs during the grace phase.
	if (await handoffRaw(rt, req, res, addr.ip)) return true;
	{
		const host =
			(req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0].trim() ||
			req.headers.host ||
			'';
		const origin = `${String(req.headers['x-forwarded-proto']).split(',')[0]}://${host}`;
		const to = graceRedirect(rt, origin, req.url ?? '/');
		if (to) {
			res.writeHead(303, { location: to });
			res.end();
			return true;
		}
	}
	if (path === '/verify' || path.startsWith('/verify/')) {
		await handleVerify(rt, req, res, addr.ip);
		return true;
	}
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
