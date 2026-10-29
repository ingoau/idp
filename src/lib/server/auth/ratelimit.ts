// Rate limits per account and per IP, stored in SQLite so restarts don't reset them.
// Repeated failures slow down exponentially rather than locking the account, so nobody
// can lock someone else out.
//
// Per account: FREE_TRIES failures, then waits of 30s, 90s, 270s… (max 15 min).
// Per IP: only failures across many *different* accounts count (the shape of credential
// stuffing), so a household or CGNAT sharing one address isn't punished for one person's
// typos. The IP wait never blocks a correct password for an account that has no wait of its
// own (callers check `waitMs` before trying and get `ipWaitMs` only as information), and each
// successful sign-in from the address decays its count.
//
// Every write is a single atomic statement (upsert with `failures + 1`), so concurrent
// requests can't lose each other's failures.
import { sql } from 'kysely';
import type { Runtime } from '../runtime.ts';

export const FREE_TRIES = 5;
/** Distinct accounts that may fail from one IP before it slows down. */
export const IP_FREE_ACCOUNTS = 10;
export const FORGET_AFTER = 3600e3;
const MAX_WAIT = 15 * 60e3;

export function waitFor(failures: number, free = FREE_TRIES): number {
	if (failures < free) return 0;
	return Math.min(MAX_WAIT, 30_000 * 3 ** (failures - free));
}

export interface Limit {
	/** Milliseconds until this account may try again (blocks before trying). */
	waitMs: number;
	/** Tries left before a wait kicks in. */
	triesLeft: number;
	/** Milliseconds the IP is slowed down for. Wrong guesses are refused meanwhile; right ones still pass. */
	ipWaitMs: number;
}

const accountKey = (kind: string, account: string) => `${kind}:a:${account}`;

async function accountState(rt: Runtime, kind: string, account: string | null, now: number) {
	if (!account) return { waitMs: 0, triesLeft: FREE_TRIES };
	const row = await rt.db
		.selectFrom('rate_limits')
		.select(['failures', 'last'])
		.where('key', '=', accountKey(kind, account))
		.executeTakeFirst();
	if (!row || now - row.last > FORGET_AFTER) return { waitMs: 0, triesLeft: FREE_TRIES };
	return {
		waitMs: Math.max(0, row.last + waitFor(row.failures) - now),
		triesLeft: Math.max(0, FREE_TRIES - row.failures)
	};
}

async function ipWait(rt: Runtime, kind: string, ip: string | null, now: number): Promise<number> {
	if (!ip) return 0;
	const row = await rt.db
		.selectFrom('rate_limit_ips')
		.select([sql<number>`count(*)`.as('accounts'), sql<number | null>`max(last)`.as('last')])
		.where('kind', '=', kind)
		.where('ip', '=', ip)
		.where('last', '>', now - FORGET_AFTER)
		.executeTakeFirst();
	if (!row?.last) return 0;
	return Math.max(0, row.last + waitFor(Number(row.accounts), IP_FREE_ACCOUNTS) - now);
}

/** Check before attempting. `kind` separates password, totp, email, recovery, ldap… */
export async function check(
	rt: Runtime,
	kind: string,
	account: string | null,
	ip: string | null
): Promise<Limit> {
	const now = Date.now();
	const [a, ipWaitMs] = await Promise.all([
		accountState(rt, kind, account, now),
		ipWait(rt, kind, ip, now)
	]);
	return { ...a, ipWaitMs };
}

/** Record a failed attempt. The returned `waitMs` includes the IP's wait (show it to the person). */
export async function fail(
	rt: Runtime,
	kind: string,
	account: string | null,
	ip: string | null
): Promise<Limit> {
	const now = Date.now();
	const stale = now - FORGET_AFTER;
	if (account) {
		await rt.db
			.insertInto('rate_limits')
			.values({ key: accountKey(kind, account), failures: 1, last: now })
			.onConflict((oc) =>
				oc.column('key').doUpdateSet({
					failures: sql`CASE WHEN rate_limits.last < ${stale} THEN 1 ELSE rate_limits.failures + 1 END`,
					last: now
				})
			)
			.execute();
	}
	if (ip) {
		// Without an account, every failure counts as a different one.
		const acct = account ?? `?${crypto.randomUUID()}`;
		await rt.db
			.insertInto('rate_limit_ips')
			.values({ kind, ip, account: acct, failures: 1, last: now })
			.onConflict((oc) =>
				oc
					.columns(['kind', 'ip', 'account'])
					.doUpdateSet({ failures: sql`rate_limit_ips.failures + 1`, last: now })
			)
			.execute();
	}
	const l = await check(rt, kind, account, ip);
	return { ...l, waitMs: Math.max(l.waitMs, l.ipWaitMs) };
}

/**
 * Reserve an attempt before the (slow) check, so parallel guesses can't all slip through
 * before any failure is recorded. In one transaction (the SQLite connection is exclusive for
 * it): refuse if the account is waiting, else count the attempt as a failure up front.
 * Afterwards call `succeed` (clears it) or `failReserved` (the IP side of a failure).
 */
export async function reserve(
	rt: Runtime,
	kind: string,
	account: string | null,
	ip: string | null
): Promise<{ ok: boolean; limit: Limit }> {
	const now = Date.now();
	const ipWaitMs = await ipWait(rt, kind, ip, now);
	if (!account) return { ok: true, limit: { waitMs: 0, triesLeft: FREE_TRIES, ipWaitMs } };
	const key = accountKey(kind, account);
	return rt.db.transaction().execute(async (trx) => {
		const row = await trx
			.selectFrom('rate_limits')
			.select(['failures', 'last'])
			.where('key', '=', key)
			.executeTakeFirst();
		const before = !row || now - row.last > FORGET_AFTER ? 0 : row.failures;
		const waitMs = row && before ? Math.max(0, row.last + waitFor(before) - now) : 0;
		if (waitMs > 0)
			return {
				ok: false,
				limit: { waitMs, triesLeft: Math.max(0, FREE_TRIES - before), ipWaitMs }
			};
		await trx
			.insertInto('rate_limits')
			.values({ key, failures: before + 1, last: now })
			.onConflict((oc) => oc.column('key').doUpdateSet({ failures: before + 1, last: now }))
			.execute();
		return {
			ok: true,
			limit: { waitMs: 0, triesLeft: Math.max(0, FREE_TRIES - before), ipWaitMs }
		};
	});
}

/** A reserved attempt failed: the account side is already counted; record the IP side. */
export async function failReserved(
	rt: Runtime,
	kind: string,
	account: string | null,
	ip: string | null
): Promise<Limit> {
	const now = Date.now();
	if (!account) return fail(rt, kind, null, ip);
	if (ip)
		await rt.db
			.insertInto('rate_limit_ips')
			.values({ kind, ip, account, failures: 1, last: now })
			.onConflict((oc) =>
				oc
					.columns(['kind', 'ip', 'account'])
					.doUpdateSet({ failures: sql`rate_limit_ips.failures + 1`, last: now })
			)
			.execute();
	const l = await check(rt, kind, account, ip);
	return { ...l, waitMs: Math.max(l.waitMs, l.ipWaitMs) };
}

/** A successful attempt: clears the account's failures and decays the IP's count by one account. */
export async function succeed(
	rt: Runtime,
	kind: string,
	account: string | null,
	ip: string | null = null
): Promise<void> {
	if (account)
		await rt.db.deleteFrom('rate_limits').where('key', '=', accountKey(kind, account)).execute();
	if (!ip) return;
	// The account's own earlier typos from here no longer count…
	if (account)
		await rt.db
			.deleteFrom('rate_limit_ips')
			.where('kind', '=', kind)
			.where('ip', '=', ip)
			.where('account', '=', account)
			.execute();
	// …and one more (the oldest) is forgiven, so a busy shared address recovers on its own.
	await sql`DELETE FROM rate_limit_ips WHERE rowid = (SELECT rowid FROM rate_limit_ips WHERE kind = ${kind} AND ip = ${ip} ORDER BY last LIMIT 1)`.execute(
		rt.db
	);
}

/** Housekeeping: drop rows nobody remembers any more. */
export async function pruneRateLimits(rt: Runtime, now = Date.now()): Promise<void> {
	await rt.db
		.deleteFrom('rate_limits')
		.where('last', '<', now - FORGET_AFTER - MAX_WAIT)
		.execute();
	await rt.db
		.deleteFrom('rate_limit_ips')
		.where('last', '<', now - FORGET_AFTER - MAX_WAIT)
		.execute();
}

export function formatWait(ms: number): string {
	const s = Math.ceil(ms / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
