// Rate limits per account and per IP. Repeated failures slow down exponentially rather
// than locking the account, so nobody can lock someone else out.
import type { Runtime } from '../runtime.ts';

interface Entry {
	failures: number;
	last: number;
}

export const FREE_TRIES = 5;
const FORGET_AFTER = 3600e3;
const MAX_WAIT = 15 * 60e3;
const IP_FREE_TRIES = 30;

function store(rt: Runtime) {
	return rt.feature('ratelimit', () => new Map<string, Entry>());
}

export function waitFor(failures: number, free = FREE_TRIES): number {
	if (failures < free) return 0;
	return Math.min(MAX_WAIT, 30_000 * 3 ** (failures - free));
}

function get(rt: Runtime, key: string): Entry {
	const e = store(rt).get(key);
	if (!e || Date.now() - e.last > FORGET_AFTER) return { failures: 0, last: 0 };
	return e;
}

export interface Limit {
	/** Milliseconds until another try is allowed. */
	waitMs: number;
	/** Tries left before a wait kicks in. */
	triesLeft: number;
}

/** Check before attempting. `kind` separates password, totp, email, recovery, ldap. */
export function check(rt: Runtime, kind: string, account: string | null, ip: string | null): Limit {
	const now = Date.now();
	let waitMs = 0;
	let triesLeft = FREE_TRIES;
	if (account) {
		const e = get(rt, `${kind}:a:${account}`);
		waitMs = Math.max(waitMs, e.last + waitFor(e.failures) - now);
		triesLeft = Math.max(0, FREE_TRIES - e.failures);
	}
	if (ip) {
		const e = get(rt, `${kind}:ip:${ip}`);
		waitMs = Math.max(waitMs, e.last + waitFor(e.failures, IP_FREE_TRIES) - now);
	}
	return { waitMs: Math.max(0, waitMs), triesLeft };
}

export function fail(rt: Runtime, kind: string, account: string | null, ip: string | null): Limit {
	const now = Date.now();
	for (const key of [account && `${kind}:a:${account}`, ip && `${kind}:ip:${ip}`]) {
		if (!key) continue;
		const e = get(rt, key);
		store(rt).set(key, { failures: e.failures + 1, last: now });
	}
	return check(rt, kind, account, ip);
}

export function succeed(rt: Runtime, kind: string, account: string | null) {
	if (account) store(rt).delete(`${kind}:a:${account}`);
}

export function formatWait(ms: number): string {
	const s = Math.ceil(ms / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
