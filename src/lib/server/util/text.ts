export function levenshtein(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0];
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return dp[b.length];
}

/** The closest option within a small edit distance, for "did you mean" hints. */
export function closest(value: string, options: readonly string[]): string | undefined {
	let best: string | undefined;
	let bestD = Infinity;
	for (const o of options) {
		const d = levenshtein(value.toLowerCase(), o.toLowerCase());
		if (d < bestD) {
			bestD = d;
			best = o;
		}
	}
	return best !== undefined && bestD <= Math.max(2, Math.floor(value.length / 3))
		? best
		: undefined;
}

export function initials(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (!parts.length) return '?';
	if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
	return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * A request path safe to log or audit: one-time tokens in setup and invite links (and codes
 * in forward-auth / handoff query strings) are replaced, so logs never hold a working link.
 */
export function redactPath(pathAndQuery: string): string {
	const [path, query] = pathAndQuery.split(/\?(.*)/s, 2);
	const p = path.replace(/^\/(setup|join)\/[^/]+/, '/$1/[token]');
	if (!query) return p;
	const q = new URLSearchParams(query);
	for (const k of ['c', 'code', 't', 'token', 'state']) if (q.has(k)) q.set(k, '[redacted]');
	return `${p}?${q.toString().replace(/%5Bredacted%5D/g, '[redacted]')}`;
}
