import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db/index.ts';
import type { Runtime } from '../runtime.ts';
import {
	check,
	fail,
	FREE_TRIES,
	IP_FREE_ACCOUNTS,
	pruneRateLimits,
	reserve,
	failReserved,
	succeed,
	FORGET_AFTER
} from './ratelimit.ts';

function fakeRt(file = ':memory:') {
	const { db, sqlite } = openDb(file);
	return { db, sqlite } as unknown as Runtime & { sqlite: { close(): void } };
}

const IP = '203.0.113.7';

describe('rate limits', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000_000_000);
	});
	afterEach(() => vi.useRealTimers());

	it('slows an account down after the free tries', async () => {
		const rt = fakeRt();
		for (let i = 0; i < FREE_TRIES - 1; i++)
			expect((await fail(rt, 'password', 'alice', IP)).waitMs).toBe(0);
		const after = await fail(rt, 'password', 'alice', IP);
		expect(after.triesLeft).toBe(0);
		expect(after.waitMs).toBe(30_000);
		expect((await check(rt, 'password', 'alice', null)).waitMs).toBe(30_000);
		vi.advanceTimersByTime(30_001);
		expect((await check(rt, 'password', 'alice', null)).waitMs).toBe(0);
		// Kinds are separate.
		expect((await check(rt, 'totp', 'alice', null)).triesLeft).toBe(FREE_TRIES);
	});

	it('does not slow an IP down for many failures on one account (shared address, one person)', async () => {
		const rt = fakeRt();
		for (let i = 0; i < 40; i++) await fail(rt, 'password', 'alice', IP);
		const l = await check(rt, 'password', 'bob', IP);
		expect(l.ipWaitMs).toBe(0);
		expect(l.waitMs).toBe(0);
	});

	it('slows an IP down for failures across many accounts, but lets a correct password through', async () => {
		const rt = fakeRt();
		for (let i = 0; i < IP_FREE_ACCOUNTS - 1; i++)
			expect((await fail(rt, 'password', `user${i}`, IP)).waitMs).toBe(0);
		const last = await fail(rt, 'password', `user${IP_FREE_ACCOUNTS}`, IP);
		expect(last.ipWaitMs).toBe(30_000);
		// The wrong guess reports the IP wait to show to the person.
		expect(last.waitMs).toBe(30_000);
		// Another account with no failures of its own isn't blocked before trying…
		const l = await check(rt, 'password', 'carol', IP);
		expect(l.waitMs).toBe(0);
		expect(l.ipWaitMs).toBe(30_000);
		// …and a wrong guess from it is refused with the IP's wait.
		expect((await fail(rt, 'password', 'dave', IP)).waitMs).toBeGreaterThan(30_000);
		// Other addresses are unaffected.
		expect((await check(rt, 'password', 'carol', '198.51.100.1')).ipWaitMs).toBe(0);
	});

	it('decays the IP count on successful sign-ins', async () => {
		const rt = fakeRt();
		for (let i = 0; i < IP_FREE_ACCOUNTS + 2; i++) await fail(rt, 'password', `user${i}`, IP);
		expect((await check(rt, 'password', null, IP)).ipWaitMs).toBeGreaterThan(0);
		// user0 gets it right: their own failure and one more are forgiven, and the account is clear.
		await succeed(rt, 'password', 'user0', IP);
		expect((await check(rt, 'password', 'user0', null)).triesLeft).toBe(FREE_TRIES);
		const n = await rt.db
			.selectFrom('rate_limit_ips')
			.select((eb) => eb.fn.countAll<number>().as('n'))
			.executeTakeFirstOrThrow();
		expect(Number(n.n)).toBe(IP_FREE_ACCOUNTS);
		await succeed(rt, 'password', 'someone', IP);
		expect((await check(rt, 'password', null, IP)).ipWaitMs).toBe(0);
	});

	it('counts failures without an account as distinct', async () => {
		const rt = fakeRt();
		for (let i = 0; i < IP_FREE_ACCOUNTS; i++) await fail(rt, 'reset', null, IP);
		expect((await check(rt, 'reset', null, IP)).ipWaitMs).toBeGreaterThan(0);
	});

	it('is safe under concurrent failures', async () => {
		const rt = fakeRt();
		await Promise.all(Array.from({ length: 20 }, () => fail(rt, 'password', 'alice', IP)));
		const row = await rt.db.selectFrom('rate_limits').select('failures').executeTakeFirstOrThrow();
		expect(row.failures).toBe(20);
	});

	it('forgets old failures and prunes stale rows', async () => {
		const rt = fakeRt();
		for (let i = 0; i < FREE_TRIES + 2; i++) await fail(rt, 'password', 'alice', IP);
		vi.advanceTimersByTime(FORGET_AFTER + 1);
		expect((await check(rt, 'password', 'alice', IP)).triesLeft).toBe(FREE_TRIES);
		// A failure after forgetting starts the count again.
		expect((await fail(rt, 'password', 'alice', IP)).triesLeft).toBe(FREE_TRIES - 1);
		vi.advanceTimersByTime(2 * FORGET_AFTER);
		await pruneRateLimits(rt);
		expect(await rt.db.selectFrom('rate_limits').selectAll().execute()).toHaveLength(0);
		expect(await rt.db.selectFrom('rate_limit_ips').selectAll().execute()).toHaveLength(0);
	});

	it('survives a restart', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-rl-'));
		try {
			const file = path.join(dir, 'idp.db');
			const a = fakeRt(file);
			for (let i = 0; i < FREE_TRIES; i++) await fail(a, 'password', 'alice', IP);
			a.sqlite.close();
			const b = fakeRt(file);
			expect((await check(b, 'password', 'alice', IP)).waitMs).toBe(30_000);
			b.sqlite.close();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('reserves attempts atomically: parallel wrong guesses never exceed the free tries', async () => {
		const rt = fakeRt();
		let verified = 0;
		const attempt = async () => {
			const r = await reserve(rt, 'password', 'alice', IP);
			if (!r.ok) return;
			verified++;
			await new Promise((res) => setTimeout(res, 5)); // slow hash
			await failReserved(rt, 'password', 'alice', IP);
		};
		vi.useRealTimers();
		await Promise.all(Array.from({ length: 30 }, attempt));
		expect(verified).toBe(FREE_TRIES);
		const l = await check(rt, 'password', 'alice', null);
		expect(l.triesLeft).toBe(0);
		expect(l.waitMs).toBeGreaterThan(0);
	});

	it('a reserved attempt that succeeds clears the count', async () => {
		const rt = fakeRt();
		await reserve(rt, 'password', 'bob', IP);
		await failReserved(rt, 'password', 'bob', IP);
		expect((await check(rt, 'password', 'bob', null)).triesLeft).toBe(FREE_TRIES - 1);
		const r = await reserve(rt, 'password', 'bob', IP);
		expect(r.ok).toBe(true);
		await succeed(rt, 'password', 'bob', IP);
		expect((await check(rt, 'password', 'bob', null)).triesLeft).toBe(FREE_TRIES);
	});
});
