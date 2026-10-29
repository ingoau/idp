// Helpers for /icons: response headers, a bounded memory of icons the CDN doesn't have, and a
// rate limit on CDN fetches, so random names can't fill the disk or hammer the CDN.

/** Headers on every icon response, cached or fresh. SVGs can carry scripts: sandbox them. */
export function iconHeaders(type: string): Record<string, string> {
	const h: Record<string, string> = {
		'content-type': type,
		'cache-control': 'public, max-age=86400',
		'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
		'x-content-type-options': 'nosniff'
	};
	if (type.startsWith('image/svg')) h['content-disposition'] = 'inline';
	return h;
}

/** Least-recently-used set with expiry (insertion order of a Map is the recency order). */
export class MissCache {
	private m = new Map<string, number>();
	constructor(
		private max = 1000,
		private ttlMs = 24 * 3600e3
	) {}
	has(key: string, now = Date.now()): boolean {
		const at = this.m.get(key);
		if (at === undefined) return false;
		if (now - at > this.ttlMs) {
			this.m.delete(key);
			return false;
		}
		this.m.delete(key);
		this.m.set(key, at);
		return true;
	}
	add(key: string, now = Date.now()) {
		this.m.delete(key);
		this.m.set(key, now);
		while (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
	}
	get size() {
		return this.m.size;
	}
}

/** Token bucket: `perMinute` fetches, refilled continuously. */
export class FetchLimiter {
	private tokens: number;
	private last: number;
	constructor(
		private perMinute = 30,
		now = Date.now()
	) {
		this.tokens = perMinute;
		this.last = now;
	}
	take(now = Date.now()): boolean {
		this.tokens = Math.min(
			this.perMinute,
			this.tokens + ((now - this.last) / 60e3) * this.perMinute
		);
		this.last = now;
		if (this.tokens < 1) return false;
		this.tokens -= 1;
		return true;
	}
}
