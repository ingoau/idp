import type { RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import { loadSession, sessionCookieName } from '../auth/sessions.ts';
import { permissionsFor, userGroups } from '../services/directory.ts';
import { INTERNAL, interactionDetailsStore } from '../http.ts';
import { upstreamStale } from '../upstreams/service.ts';

export async function locals(rt: Runtime, event: RequestEvent) {
	const h = event.request.headers;
	const l = event.locals;
	l.rt = rt;
	l.ip = h.get(INTERNAL.ip) ?? event.getClientAddress();
	l.userAgent = h.get('user-agent');
	l.untrustedForward = h.get(INTERNAL.untrusted) === '1';
	const token = event.cookies.get(sessionCookieName(rt)) ?? null;
	l.sessionToken = token;
	l.session = await loadSession(rt, token);
	// Upstream-synced sessions past resync_after + 1h: background requests get treated as
	// signed out until a navigation bounces through the provider again.
	if (l.session && h.get('sec-fetch-mode') !== 'navigate' && upstreamStale(rt, l.session.session))
		l.session = null;
	l.groups = l.session ? await userGroups(rt, l.session.user.id) : [];
	l.perms = permissionsFor(rt.config, l.groups);
	l.interaction = null;
	l.interactionError = h.get(INTERNAL.interactionError);
	const tag = h.get(INTERNAL.interaction);
	if (tag) {
		const [nonce, uid] = tag.split('.');
		const entry = interactionDetailsStore(rt).get(uid);
		if (nonce === rt.internalNonce && entry)
			l.interaction = { uid, details: entry.details as InteractionDetails };
	}
}

export function securityHeaders(_rt: Runtime, event: RequestEvent, response: Response) {
	const h = response.headers;
	h.set('x-content-type-options', 'nosniff');
	h.set('referrer-policy', 'same-origin');
	h.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
	if (!event.url.pathname.startsWith('/embed')) h.set('x-frame-options', 'DENY');
	if (event.url.protocol === 'https:') h.set('strict-transport-security', 'max-age=31536000');
}
