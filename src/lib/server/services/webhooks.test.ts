import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliverDue, emitWebhook, startWebhookWorker } from './webhooks.ts';
import { testRt } from '../web/test-rt.ts';
import type { Runtime } from '../runtime.ts';

let server: http.Server;
let base = '';
const hits: string[] = [];

beforeAll(async () => {
	server = http.createServer((req, res) => {
		hits.push(req.url ?? '');
		if (req.url === '/moved') {
			res.writeHead(302, { location: `${base}/target` });
			res.end();
		} else if (req.url === '/slow') {
			setTimeout(() => res.end('ok'), 80);
		} else res.end('ok');
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function rtWith(pathname: string): Runtime {
	const rt = testRt({
		'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
webhooks:
  h:
    url: ${base}${pathname}
`
	});
	(rt as { version: string }).version = 'test';
	return rt;
}

const rows = (rt: Runtime) => rt.db.selectFrom('webhook_deliveries').selectAll().execute();

describe('webhook deliveries', () => {
	it('doesn’t follow redirects', async () => {
		hits.length = 0;
		const rt = rtWith('/moved');
		await emitWebhook(rt, 'user.created', {});
		await deliverDue(rt);
		const [d] = await rows(rt);
		expect(hits).toEqual(['/moved']);
		expect(d).toMatchObject({ status: 'pending', last_status: 302, claimed_at: null });
		expect(d.last_error).toMatch(/redirects aren’t followed/);
	});

	it('skips a delivery another worker has claimed, until its lease runs out', async () => {
		hits.length = 0;
		const rt = rtWith('/ok');
		await emitWebhook(rt, 'user.created', {});
		await rt.db
			.updateTable('webhook_deliveries')
			.set({ status: 'sending', claimed_at: Date.now() })
			.execute();
		await deliverDue(rt);
		expect(hits).toHaveLength(0);
		await rt.db
			.updateTable('webhook_deliveries')
			.set({ claimed_at: Date.now() - 10 * 60e3 })
			.execute();
		await deliverDue(rt);
		expect(hits).toEqual(['/ok']);
		expect((await rows(rt))[0].status).toBe('delivered');
	});

	it('only queues from the CLI', async () => {
		hits.length = 0;
		const rt = rtWith('/ok');
		(rt as { opts: unknown }).opts = { services: false };
		await emitWebhook(rt, 'user.created', {});
		await new Promise((r) => setTimeout(r, 30));
		expect(hits).toHaveLength(0);
	});

	it('waits for a delivery in flight when stopping', async () => {
		const rt = rtWith('/slow');
		await emitWebhook(rt, 'user.created', {});
		startWebhookWorker(rt);
		const run = deliverDue(rt);
		await new Promise((r) => setTimeout(r, 10));
		for (const fn of rt.hooks.stop) await fn();
		expect((await rows(rt))[0].status).toBe('delivered');
		await run;
	});
});
