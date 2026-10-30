// The public origin (scheme + host) of a request comes from configuration, never from what
// the client or proxy claims. The Host header (or, from a trusted proxy, X-Forwarded-Host)
// only selects which configured address the request was made to.
import type { Config } from '../config/resolve.ts';

export interface OriginChoice {
	/** `https://id.home.example` */
	origin: string;
	/** `https` (no colon) */
	proto: string;
	/** `id.home.example[:port]` */
	host: string;
	/** A configured address matched the request; false means we fell back to server.url. */
	matched: boolean;
}

const cache = new WeakMap<Config, URL[]>();

/** server.url, next_url, previous_urls and every forward_auth.domains[].host (with server.url's scheme and port). */
export function configuredOrigins(c: Config): URL[] {
	let list = cache.get(c);
	if (list) return list;
	list = [];
	const add = (u: string | undefined) => {
		if (!u) return;
		try {
			const url = new URL(u);
			if (!list!.some((o) => o.origin === url.origin)) list!.push(url);
		} catch {
			/* invalid: config validation reports it */
		}
	};
	add(c.url);
	add(c.nextUrl);
	for (const u of c.previousUrls) add(u);
	const main = new URL(c.url);
	for (const d of c.forwardAuth.domains)
		add(`${main.protocol}//${d.host}${main.port ? `:${main.port}` : ''}`);
	cache.set(c, list);
	return list;
}

function first(v: string | string[] | undefined): string | undefined {
	const s = Array.isArray(v) ? v[0] : v;
	const f = s?.split(',')[0].trim().toLowerCase();
	return f || undefined;
}

function hostnameOf(host: string): string {
	return host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
}

function pick(list: URL[], host: string | undefined, proto: string | undefined): URL | undefined {
	if (!host) return undefined;
	const byScheme = (cands: URL[]) =>
		cands.find((u) => proto && u.protocol === `${proto}:`) ?? cands[0];
	const exact = list.filter((u) => u.host === host);
	if (exact.length) return byScheme(exact);
	// Port differences (a proxy that drops or adds it) still select a configured address.
	const name = hostnameOf(host);
	const loose = list.filter((u) => hostnameOf(u.host) === name);
	return loose.length ? byScheme(loose) : undefined;
}

function choice(u: URL, matched: boolean): OriginChoice {
	return { origin: u.origin, proto: u.protocol.slice(0, -1), host: u.host, matched };
}

/**
 * Pick the configured origin a request was made to. `forwarded` must only be passed when the
 * peer is a trusted proxy. In `lenient` mode (dev server) an unmatched Host is kept as-is,
 * with server.url's scheme, so the dev server works on any address.
 */
export function selectOrigin(
	c: Config,
	req: {
		host?: string | string[];
		forwardedHost?: string | string[];
		forwardedProto?: string | string[];
	},
	opts: { lenient?: boolean } = {}
): OriginChoice {
	const list = configuredOrigins(c);
	const proto = first(req.forwardedProto);
	const viaFwd = pick(list, first(req.forwardedHost), proto);
	if (viaFwd) return choice(viaFwd, true);
	const host = first(req.host);
	const viaHost = pick(list, host, proto);
	if (viaHost) return choice(viaHost, true);
	const main = list[0] ?? new URL(c.url);
	if (opts.lenient && host && /^[a-z0-9.-]+(:\d+)?$|^\[[0-9a-f:.]+\](:\d+)?$/.test(host)) {
		try {
			return choice(new URL(`${main.protocol}//${host}`), false);
		} catch {
			/* fall through */
		}
	}
	return choice(main, false);
}
