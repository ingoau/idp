// Webhooks: queued in the database, HMAC-signed with a derived secret, retried with
// exponential backoff for up to 24 hours.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Runtime } from '../runtime.ts';
import { deriveSecret, randomId } from '../crypto.ts';

const MAX_AGE = 24 * 3600e3;

export function webhookSecret(rt: Runtime, key: string): string {
	const w = rt.config.webhooks.get(key);
	const s = w?.secret;
	if (s && 'file' in s) return fs.readFileSync(s.file, 'utf8').trim();
	if (s && 'env' in s) return process.env[s.env] ?? '';
	return deriveSecret(rt.keys, `webhook:v1:${key}`);
}

export async function emitWebhook(rt: Runtime, event: string, data: Record<string, unknown>) {
	const hooks = [...rt.config.webhooks.values()].filter(
		(w) => !w.events?.length || w.events.includes(event) || w.events.includes('*')
	);
	if (!hooks.length) return;
	const now = Date.now();
	for (const w of hooks) {
		const id = randomId(12);
		await rt.db
			.insertInto('webhook_deliveries')
			.values({
				id,
				webhook: w.key,
				event,
				payload: JSON.stringify({ id, event, at: new Date(now).toISOString(), data }),
				status: 'pending',
				attempts: 0,
				next_attempt_at: now,
				created_at: now
			})
			.execute();
	}
	void deliverDue(rt);
}

export function sign(secret: string, body: string, ts: number): string {
	return 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
}

let running = false;
export async function deliverDue(rt: Runtime) {
	if (running) return;
	running = true;
	try {
		const due = await rt.db
			.selectFrom('webhook_deliveries')
			.selectAll()
			.where('status', '=', 'pending')
			.where('next_attempt_at', '<=', Date.now())
			.limit(50)
			.execute();
		for (const d of due) {
			const w = rt.config.webhooks.get(d.webhook);
			if (!w) {
				await rt.db
					.updateTable('webhook_deliveries')
					.set({ status: 'failed', last_error: 'webhook removed from config' })
					.where('id', '=', d.id)
					.execute();
				continue;
			}
			const ts = Math.floor(Date.now() / 1000);
			let status: number | null = null;
			let error: string | null = null;
			try {
				const res = await fetch(w.url, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						'user-agent': `idp/${rt.version}`,
						'x-idp-event': d.event,
						'x-idp-delivery': d.id,
						'x-idp-timestamp': String(ts),
						'x-idp-signature': sign(webhookSecret(rt, d.webhook), d.payload, ts)
					},
					body: d.payload,
					signal: AbortSignal.timeout(10_000)
				});
				status = res.status;
				if (!res.ok) error = `HTTP ${res.status}`;
			} catch (e) {
				error = (e as Error).message;
			}
			const attempts = d.attempts + 1;
			if (!error) {
				await rt.db
					.updateTable('webhook_deliveries')
					.set({
						status: 'delivered',
						attempts,
						last_status: status,
						last_error: null,
						delivered_at: Date.now(),
						next_attempt_at: null
					})
					.where('id', '=', d.id)
					.execute();
			} else {
				const delay = Math.min(30_000 * 2 ** (attempts - 1), 3 * 3600e3);
				const next = Date.now() + delay;
				const giveUp = next - d.created_at > MAX_AGE;
				await rt.db
					.updateTable('webhook_deliveries')
					.set({
						status: giveUp ? 'failed' : 'pending',
						attempts,
						last_status: status,
						last_error: error,
						next_attempt_at: giveUp ? null : next
					})
					.where('id', '=', d.id)
					.execute();
			}
		}
	} finally {
		running = false;
	}
}

export async function retryDelivery(rt: Runtime, id: string) {
	await rt.db
		.updateTable('webhook_deliveries')
		.set({ status: 'pending', next_attempt_at: Date.now() })
		.where('id', '=', id)
		.execute();
	await deliverDue(rt);
}

export function startWebhookWorker(rt: Runtime) {
	const t = setInterval(() => void deliverDue(rt), 15_000);
	t.unref();
	rt.hooks.stop.push(() => clearInterval(t));
}
