import { beforeAll, describe, expect, it } from 'vitest';
import {
	OUTBOX,
	deliverEmails,
	emailDeliveries,
	emailTrouble,
	retryEmail,
	sendMail,
	setTransportForTests
} from './email.ts';
import { pruneRetained } from './housekeeping.ts';
import { testRt } from '../web/test-rt.ts';
import type { Runtime } from '../runtime.ts';

beforeAll(() => {
	process.env.IDP_TEMPLATES_DIR = '/nonexistent';
});

const SMTP = `
version: 1
groups:
  admins: { permissions: [admin] }
smtp:
  host: 127.0.0.1
  from: idp@home.example
`;

function fake(rt: Runtime) {
	const f = { sent: [] as { to: string; subject: string; text: string }[], fail: '' as string };
	setTransportForTests(rt, {
		sendMail: (async (m: { to: string; subject: string; text: string }) => {
			if (f.fail) throw new Error(f.fail);
			f.sent.push(m);
			return {};
		}) as never
	});
	return f;
}

const rows = (rt: Runtime) => rt.db.selectFrom('email_outbox').selectAll().execute();

describe('email outbox', () => {
	it('does nothing without smtp', async () => {
		const rt = testRt();
		expect(await sendMail(rt, 'a@x', 'join-request', { requester: 'Bo' })).toBe(false);
		expect(await rows(rt)).toHaveLength(0);
	});

	it('queues without waiting for the mail server, then sends', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		const f = fake(rt);
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		setTransportForTests(rt, {
			sendMail: (async (m: never) => {
				await gate;
				f.sent.push(m);
			}) as never
		});
		const t0 = performance.now();
		expect(await sendMail(rt, 'a@x', 'login-code', { user: 'Al', code: '123456' })).toBe(true);
		expect(performance.now() - t0).toBeLessThan(500);
		expect(f.sent).toHaveLength(0);
		const [r] = await rows(rt);
		expect(r).toMatchObject({ to: 'a@x', template: 'login-code', sensitive: 1 });
		expect(r.expires_at! - r.created_at).toBe(10 * 60e3);
		release();
		await deliverEmails(rt);
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0].subject).toContain('123456');
		const [after] = await rows(rt);
		expect(after.status).toBe('sent');
		// The code is gone from the database once it's sent.
		expect(after.text).toBeNull();
		expect(after.html).toBeNull();
	});

	it('keeps notices (not sensitive) and has no expiry for them', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		fake(rt);
		await sendMail(rt, 'a@x', 'join-request', { requester: 'Bo', group: 'g', link: 'x' });
		await deliverEmails(rt);
		const [r] = await rows(rt);
		expect(r).toMatchObject({ status: 'sent', sensitive: 0, expires_at: null });
		expect(r.text).toContain('Bo');
	});

	it('backs off exponentially, then gives up after 24 hours', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		const f = fake(rt);
		f.fail = 'connect ECONNREFUSED';
		await sendMail(rt, 'a@x', 'join-request', { requester: 'Bo' });
		let now = Date.now();
		const clock = () => now;
		const gaps: number[] = [];
		for (let i = 0; i < 40; i++) {
			await deliverEmails(rt, clock);
			const [r] = await rows(rt);
			if (r.status !== 'pending') break;
			gaps.push(r.next_attempt_at! - now);
			now = r.next_attempt_at!;
		}
		// The first try ran as soon as it was queued (real clock), so allow a little slack there.
		expect(gaps[0]).toBeGreaterThanOrEqual(30e3);
		expect(gaps[0]).toBeLessThan(31e3);
		expect(gaps.slice(1, 4)).toEqual([60e3, 120e3, 240e3]);
		expect(Math.max(...gaps)).toBe(OUTBOX.maxRetryMs);
		const [r] = await rows(rt);
		expect(r.status).toBe('failed');
		expect(r.last_error).toBe('connect ECONNREFUSED');
		expect(now - r.created_at).toBeLessThanOrEqual(OUTBOX.maxAgeMs);
		const trouble = await emailTrouble(rt, 0);
		expect(trouble).toMatchObject({ failed: 1, lastError: 'connect ECONNREFUSED' });
		// A notice can be retried; it goes out once the server is back.
		f.fail = '';
		const list = await emailDeliveries(rt);
		expect(list.rows[0].canRetry).toBe(true);
		expect(await retryEmail(rt, r.id)).toBe(true);
		expect((await rows(rt))[0].status).toBe('sent');
		expect(f.sent).toHaveLength(1);
	});

	it('drops codes that expire before they can be sent, and clears them', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		const f = fake(rt);
		f.fail = 'greeting never received';
		await sendMail(rt, 'a@x', 'login-code', { code: '999999' });
		let now = Date.now();
		for (let i = 0; i < 10; i++) {
			await deliverEmails(rt, () => now);
			const [r] = await rows(rt);
			if (r.status !== 'pending') break;
			now = r.next_attempt_at!;
		}
		const [r] = await rows(rt);
		expect(r.status).toBe('expired');
		expect(r.text).toBeNull();
		expect(f.sent).toHaveLength(0);
		expect(await retryEmail(rt, r.id)).toBe(false);
		const list = await emailDeliveries(rt);
		// Sensitive subjects (they carry the code) are never shown.
		expect(list.rows[0]).toMatchObject({ subject: null, canRetry: false, sensitive: true });
	});

	it('expires pending mail whose link ran out while the server was away', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		fake(rt);
		const now = Date.now();
		// Caller-provided expiry (setup links): already past by the time the worker runs.
		await sendMail(rt, 'a@x', 'setup-link', { link: 'https://x/s' }, { expiresAt: now - 1 });
		const [r] = await rows(rt);
		expect(r.status === 'expired' || r.status === 'pending').toBe(true);
		await deliverEmails(rt);
		const [after] = await rows(rt);
		expect(after).toMatchObject({ status: 'expired', text: null, html: null });
	});

	it('leaves mail pending while smtp is gone from config', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		await sendMail(rt, 'a@x', 'join-request', { requester: 'Bo' });
		setTransportForTests(rt, null);
		(rt.config as { smtp: unknown }).smtp = undefined;
		await deliverEmails(rt);
		expect((await rows(rt))[0].status).toBe('pending');
	});

	it('prunes old finished rows', async () => {
		const rt = testRt({ 'idp.yaml': SMTP });
		fake(rt);
		await sendMail(rt, 'a@x', 'join-request', { requester: 'Bo' });
		await deliverEmails(rt);
		await pruneRetained(rt, Date.now() + 31 * 86400e3);
		expect(await rows(rt)).toHaveLength(0);
	});
});
