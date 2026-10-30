// Webhooks: queued in the database, HMAC-signed with a derived secret, retried with
// exponential backoff for up to 24 hours.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Runtime } from '../runtime.ts';
import { deriveSecret, randomId } from '../crypto.ts';
import { settleWithin } from './email.ts';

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
	// Only the server delivers; the CLI just queues (it closes the database when it's done).
	if (rt.opts?.services) kickDelivery(rt);
}

export function sign(secret: string, body: string, ts: number): string {
	return 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
}

/** A `sending` delivery older than this belongs to a worker that died: it goes back to pending. */
const LEASE_MS = 5 * 60e3;
/** How long the stop hook waits for deliveries in flight (below server/index.js's force exit). */
const STOP_WAIT_MS = 4_000;

interface WorkerState {
	run: Promise<void> | null;
	again: boolean;
	stopped: boolean;
}

function worker(rt: Runtime): WorkerState {
	return rt.feature<WorkerState>('webhooks.worker', () => ({
		run: null,
		again: false,
		stopped: false
	}));
}

/**
 * Deliver what's due. Each webhook gets its own lane (in order, one at a time, stopping at the
 * first failure), and lanes run side by side, so one dead endpoint doesn't hold up the others.
 * Single-flight: a call while a run is going makes it go round once more.
 */
export function deliverDue(rt: Runtime): Promise<void> {
	const st = worker(rt);
	if (st.stopped) return Promise.resolve();
	if (st.run) {
		st.again = true;
		return st.run;
	}
	st.run = runQueue(rt, st).finally(() => (st.run = null));
	return st.run;
}

async function runQueue(rt: Runtime, st: WorkerState) {
	do {
		st.again = false;
		const now = Date.now();
		// Take back deliveries whose worker died mid-send.
		await rt.db
			.updateTable('webhook_deliveries')
			.set({ status: 'pending', claimed_at: null })
			.where('status', '=', 'sending')
			.where((eb) => eb.or([eb('claimed_at', 'is', null), eb('claimed_at', '<', now - LEASE_MS)]))
			.execute();
		const due = await rt.db
			.selectFrom('webhook_deliveries')
			.selectAll()
			.where('status', '=', 'pending')
			.where('next_attempt_at', '<=', now)
			.orderBy('next_attempt_at')
			.orderBy('created_at')
			.limit(200)
			.execute();
		const lanes = new Map<string, typeof due>();
		for (const d of due) {
			const lane = lanes.get(d.webhook) ?? [];
			if (lane.length < 25) lane.push(d);
			lanes.set(d.webhook, lane);
		}
		await Promise.all(
			[...lanes.values()].map(async (lane) => {
				for (const d of lane) {
					if (st.stopped) return;
					const r = await deliverOne(rt, d);
					if (r === 'failed') break;
				}
			})
		);
	} while (st.again && !st.stopped);
}

type Delivery = {
	id: string;
	webhook: string;
	event: string;
	payload: string;
	attempts: number;
	created_at: number;
};

/** One attempt. */
async function deliverOne(rt: Runtime, d: Delivery): Promise<'delivered' | 'failed' | 'skipped'> {
	// Claim it first, so another run (or process) doesn't send it twice.
	const claimed = await rt.db
		.updateTable('webhook_deliveries')
		.set({ status: 'sending', claimed_at: Date.now() })
		.where('id', '=', d.id)
		.where('status', '=', 'pending')
		.executeTakeFirst();
	if (!Number(claimed.numUpdatedRows ?? 0)) return 'skipped';
	const w = rt.config.webhooks.get(d.webhook);
	if (!w) {
		await rt.db
			.updateTable('webhook_deliveries')
			.set({
				status: 'failed',
				last_error: 'webhook removed from config',
				next_attempt_at: null,
				claimed_at: null
			})
			.where('id', '=', d.id)
			.execute();
		return 'skipped';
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
			// A redirect could point the signed payload anywhere (say, an internal address).
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000)
		});
		status = res.status;
		if (res.status >= 300 && res.status < 400) {
			const to = res.headers.get('location');
			error = `HTTP ${res.status} redirect${to ? ` to ${to.slice(0, 200)}` : ''}: redirects aren’t followed; put the final URL in the webhook’s config`;
		} else if (!res.ok) error = `HTTP ${res.status}`;
		await res.body?.cancel().catch(() => {});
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
				next_attempt_at: null,
				claimed_at: null
			})
			.where('id', '=', d.id)
			.execute();
		return 'delivered';
	}
	const delay = Math.min(30_000 * 2 ** (attempts - 1), 3 * 3600e3);
	const next = Date.now() + delay;
	const giveUp = next - d.created_at > MAX_AGE;
	await rt.db
		.updateTable('webhook_deliveries')
		.set({
			status: giveUp ? 'failed' : 'pending',
			attempts,
			last_status: status,
			last_error: error.slice(0, 500),
			next_attempt_at: giveUp ? null : next,
			claimed_at: null
		})
		.where('id', '=', d.id)
		.execute();
	return 'failed';
}

/** Fire-and-forget delivery that can't take the process down. */
export function kickDelivery(rt: Runtime) {
	deliverDue(rt).catch((e) => rt.log.error({ err: e }, 'webhook delivery failed'));
}

export async function retryDelivery(rt: Runtime, id: string) {
	await rt.db
		.updateTable('webhook_deliveries')
		.set({ status: 'pending', next_attempt_at: Date.now(), claimed_at: null })
		.where('id', '=', id)
		.where('status', '!=', 'sending')
		.execute();
	await deliverDue(rt);
}

export function startWebhookWorker(rt: Runtime) {
	const t = setInterval(() => kickDelivery(rt), 15_000);
	t.unref();
	rt.hooks.stop.push(async () => {
		clearInterval(t);
		const st = worker(rt);
		st.stopped = true;
		// Let deliveries in flight finish (and record themselves) before the database closes.
		await settleWithin(st.run, STOP_WAIT_MS);
	});
}
