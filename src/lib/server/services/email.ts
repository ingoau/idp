// Email is optional throughout. Templates are plain text with {{placeholders}}; a file
// templates/<name>.txt next to config.d overrides the built-in one. The HTML version is
// generated from the text using the brand colours. Mail is rendered when asked for and queued
// in email_outbox; a background worker sends it, retrying with backoff for up to 24 hours.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { sql, type Selectable } from 'kysely';
import type { Runtime } from '../runtime.ts';
import type { DB } from '../db/schema.ts';
import { EMAIL_CODE_TTL } from '../auth/factors.ts';
import { decrypt, encrypt } from '../crypto.ts';
import { emailErrors, emailGivenUp, emailQueued, emailSent } from '../metrics.ts';

const BUILTIN: Record<string, { subject: string; body: string }> = {
	'login-code': {
		subject: 'Your {{name}} sign-in code: {{code}}',
		body: 'Hi {{user}},\n\nYour code is {{code}}. It works for 10 minutes.\n\nIf you didn’t ask for it, you can ignore this email.'
	},
	'verify-email': {
		subject: 'Confirm your email for {{name}}',
		body: 'Hi {{user}},\n\nYour code is {{code}}. Enter it on the Profile page to confirm this address. It works for 10 minutes.'
	},
	invite: {
		subject: '{{inviter}} set you up on {{name}}',
		body: 'Hi {{user}},\n\n{{inviter}} has set you up on {{name}}. Open this link to make a passkey. It works once and expires {{expires}}.\n\n{{link}}'
	},
	'setup-link': {
		subject: 'Set up your sign-in for {{name}}',
		body: 'Hi {{user}},\n\nOpen this link to set up a way to sign in. It works once and expires {{expires}}.\n\n{{link}}'
	},
	reset: {
		subject: 'Reset your {{name}} password',
		body: 'Hi {{user}},\n\nSomeone (hopefully you) asked to reset your password. This link works for 30 minutes.\n\n{{link}}\n\nIf it wasn’t you, ignore this email. Your password stays the same.'
	},
	'join-request': {
		subject: '{{requester}} wants to join {{group}}',
		body: 'Hi {{user}},\n\n{{requester}} asked to join {{group}} on {{name}}. Approve or deny it here:\n\n{{link}}'
	},
	'factor-added': {
		subject: 'New sign-in method on your {{name}} account',
		body: 'Hi {{user}},\n\nA new {{factor}} was added to your account{{detail}}. If this wasn’t you, sign in and remove it under Security, then tell whoever runs {{name}}.\n\n{{link}}'
	},
	'help-request': {
		subject: '{{requester}} can’t set up a passkey right now',
		body: 'Hi {{user}},\n\n{{requester}} said they can’t set up a passkey right now. You can give them more time or send them a setup link:\n\n{{link}}'
	},
	'migration-reminder': {
		subject: '{{name}} is moving to {{newHost}}',
		body: 'Hi {{user}},\n\n{{name}} is moving to a new address. Sign in once at {{link}} so your passkey keeps working.'
	}
};

interface TransportCache {
	key: string;
	t: Transporter | null;
}

function passwordFileStamp(smtp: NonNullable<Runtime['config']['smtp']>): number | null {
	const p = smtp.password;
	if (!p || typeof p === 'string' || !('file' in p)) return null;
	try {
		return fs.statSync(p.file).mtimeMs;
	} catch {
		return null;
	}
}

/** The SMTP transporter for the current config (cached; exported for tests). */
export function transporter(rt: Runtime): Transporter | null {
	const smtp = rt.config.smtp;
	const cache = rt.feature<TransportCache>('email.transport', () => ({ key: '', t: null }));
	if (!smtp) {
		dropTransport(rt);
		return null;
	}
	// A rotated password file (same path, new contents) makes a new transporter too.
	const key = JSON.stringify([smtp, passwordFileStamp(smtp)]);
	if (cache.key !== key) {
		dropTransport(rt);
		let pass: string | undefined;
		const p = smtp.password;
		if (typeof p === 'string') pass = p;
		else if (p && 'file' in p) pass = fs.readFileSync(p.file, 'utf8').trim();
		else if (p && 'env' in p) pass = process.env[p.env];
		cache.t = nodemailer.createTransport({
			host: smtp.host,
			port: smtp.port ?? 587,
			secure: smtp.secure ?? smtp.port === 465,
			auth: smtp.username || pass ? { user: smtp.username ?? smtp.from, pass } : undefined,
			// One connection, reused for a batch, instead of a handshake per message.
			pool: true,
			maxConnections: 1,
			// A slow or dead mail server mustn't hold the queue for minutes.
			connectionTimeout: 10_000,
			greetingTimeout: 10_000,
			socketTimeout: 15_000
		});
		cache.key = key;
	}
	return cache.t;
}

/** Close the cached transporter (its pooled connection); the next send makes a new one. */
function dropTransport(rt: Runtime) {
	const cache = rt.feature<TransportCache>('email.transport', () => ({ key: '', t: null }));
	cache.t?.close();
	cache.t = null;
	cache.key = '';
}

export function emailEnabled(rt: Runtime): boolean {
	return !!rt.config.smtp;
}

function fill(s: string, vars: Record<string, unknown>) {
	return s.replace(/\{\{(\w+)\}\}/g, (_m, k) =>
		vars[k] === undefined || vars[k] === null ? '' : String(vars[k])
	);
}

function template(rt: Runtime, name: string) {
	const dir =
		process.env.IDP_TEMPLATES_DIR ?? path.join(path.dirname(rt.opts.configDir), 'templates');
	const file = path.join(dir, `${name}.txt`);
	if (fs.existsSync(file)) {
		const [first, ...rest] = fs.readFileSync(file, 'utf8').split('\n');
		return { subject: first.replace(/^Subject:\s*/i, ''), body: rest.join('\n').trim() };
	}
	return BUILTIN[name];
}

function escape(s: string) {
	return s.replace(
		/[&<>"]/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!
	);
}

function html(rt: Runtime, text: string) {
	const p = rt.config.branding.palette.light;
	const body = escape(text)
		.split('\n\n')
		.map((para) =>
			/^https?:\/\/\S+$/.test(para.trim())
				? `<p><a href="${para.trim()}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">Open link</a></p><p style="font-size:12px;color:#71717a;word-break:break-all">${para.trim()}</p>`
				: `<p>${para.replace(/\n/g, '<br>')}</p>`
		)
		.join('');
	return `<!doctype html><html><body style="margin:0;background:#fafafa;font-family:Lexend,system-ui,sans-serif;color:#18181b"><div style="max-width:480px;margin:32px auto;background:#fff;border:1px solid #e4e4e7;border-radius:16px;padding:28px"><div style="font-weight:700;margin-bottom:16px"><span style="background:${p.highlight};padding:0 4px">${escape(rt.config.branding.name)}</span></div>${body}</div></body></html>`;
}

/** Templates whose body is a secret (a code or a sign-in link): cleared once it's done with. */
const SENSITIVE = new Set(['login-code', 'verify-email', 'invite', 'setup-link', 'reset']);
/** How long a mail is worth sending when the caller doesn't say (the code's lifetime). */
const DEFAULT_TTL: Record<string, number> = {
	'login-code': EMAIL_CODE_TTL,
	'verify-email': EMAIL_CODE_TTL,
	reset: 30 * 60e3
};

export const OUTBOX = {
	firstRetryMs: 30_000,
	maxRetryMs: 3600e3,
	/** Give up (status `failed`) once retrying would go past this age. */
	maxAgeMs: 24 * 3600e3,
	/** A secret (code or link) never waits in the outbox longer than this. */
	maxSensitiveMs: 24 * 3600e3,
	/** A `sending` row older than this belongs to a send that died: it goes back to `pending`. */
	leaseMs: 5 * 60e3,
	/** How long the stop hook waits for a send in flight. With the webhook worker's wait and the 5s
	 * connection drain this stays below server/index.js's 15s force exit. */
	stopWaitMs: 4_000,
	batch: 50
};

/** nodemailer error codes that mean "the mail server, not this message": pause the queue. */
const SERVER_ERRORS = new Set([
	'ETIMEDOUT',
	'ECONNREFUSED',
	'ECONNRESET',
	'ECONNECTION',
	'ESOCKET',
	'EDNS',
	'ETLS',
	'EAUTH'
]);

function seal(rt: Runtime, s: string) {
	return encrypt(rt.keys, s);
}
function unseal(rt: Runtime, m: OutboxRow) {
	if (!m.encrypted) return { subject: m.subject, text: m.text, html: m.html };
	return {
		subject: decrypt(rt.keys, m.subject),
		text: m.text === null ? null : decrypt(rt.keys, m.text),
		html: m.html === null ? null : decrypt(rt.keys, m.html)
	};
}

export interface MailOptions {
	/** Don't send after this (ms epoch): the code or link inside has expired. null: never. */
	expiresAt?: number | null;
	/** Clear the body once it's sent, expired or failed. Defaults by template. */
	sensitive?: boolean;
}

/**
 * Render now and queue for the background sender. Resolves to true once queued, false when
 * email isn't set up; it never waits for the mail server, so sign-in stays fast.
 */
export async function sendMail(
	rt: Runtime,
	to: string,
	name: string,
	vars: Record<string, unknown>,
	opts: MailOptions = {}
): Promise<boolean> {
	if (!rt.config.smtp) return false;
	const tpl = template(rt, name);
	const all = { name: rt.config.branding.name, ...vars };
	const text = fill(tpl.body, all);
	const subject = fill(tpl.subject, all);
	const now = Date.now();
	const ttl = DEFAULT_TTL[name];
	const sensitive = opts.sensitive ?? SENSITIVE.has(name);
	let expiresAt =
		opts.expiresAt !== undefined ? opts.expiresAt : ttl !== undefined ? now + ttl : null;
	// A secret waits at most a day, even when the link inside lives longer.
	if (sensitive) expiresAt = Math.min(expiresAt ?? Infinity, now + OUTBOX.maxSensitiveMs);
	const body = html(rt, text);
	await rt.db
		.insertInto('email_outbox')
		.values({
			id: crypto.randomUUID(),
			to,
			template: name,
			// Codes and links are encrypted while they wait (a copy of the database or a backup
			// doesn't hand them out), and cleared once the mail is done with.
			subject: sensitive ? seal(rt, subject) : subject,
			text: sensitive ? seal(rt, text) : text,
			html: sensitive ? seal(rt, body) : body,
			encrypted: sensitive ? 1 : 0,
			status: 'pending',
			attempts: 0,
			next_attempt_at: now,
			last_error: null,
			created_at: now,
			sent_at: null,
			expires_at: expiresAt,
			sensitive: sensitive ? 1 : 0
		})
		.execute();
	emailQueued.inc({ template: name });
	rt.bus.publish({ type: 'email-changed' });
	// Only the server sends; the CLI just queues (it closes the database when it's done).
	if (rt.opts?.services) kickEmail(rt);
	return true;
}

type Sender = Pick<Transporter, 'sendMail'>;

/** Tests: send through `t` instead of SMTP (null restores the real transporter). */
export function setTransportForTests(rt: Runtime, t: Sender | null) {
	rt.feature('email.override', () => ({ t: null as Sender | null })).t = t;
}

function sender(rt: Runtime): Sender | null {
	return rt.feature('email.override', () => ({ t: null as Sender | null })).t ?? transporter(rt);
}

/** What's left of a sensitive mail once it's done with: the subject carries the code too. */
export const BODY_CLEARED = { subject: '', text: null, html: null, encrypted: 0 } as const;

interface WorkerState {
	run: Promise<void> | null;
	again: boolean;
	stopped: boolean;
	/** The mail server itself is failing: nothing is tried before this (ms epoch). */
	pausedUntil: number;
	/** Server-level failures in a row, for the queue-wide backoff. */
	serverFails: number;
}

function worker(rt: Runtime): WorkerState {
	return rt.feature<WorkerState>('email.worker', () => ({
		run: null,
		again: false,
		stopped: false,
		pausedUntil: 0,
		serverFails: 0
	}));
}

/**
 * Send what's due. Single-flight: a call while a run is going makes it go round once more, and
 * resolves when that run is done.
 */
export function deliverEmails(rt: Runtime, now: () => number = Date.now): Promise<void> {
	const st = worker(rt);
	if (st.stopped) return Promise.resolve();
	if (st.run) {
		st.again = true;
		return st.run;
	}
	st.run = runQueue(rt, st, now).finally(() => (st.run = null));
	return st.run;
}

const backoff = (n: number) => Math.min(OUTBOX.firstRetryMs * 2 ** (n - 1), OUTBOX.maxRetryMs);

/** Sweep what's past its expiry or age, and take back sends whose worker died. */
async function sweep(rt: Runtime, t: number): Promise<boolean> {
	let changed = false;
	const stale = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'pending', claimed_at: null })
		.where('status', '=', 'sending')
		.where((eb) => eb.or([eb('claimed_at', 'is', null), eb('claimed_at', '<', t - OUTBOX.leaseMs)]))
		.executeTakeFirst();
	if (Number(stale.numUpdatedRows ?? 0)) changed = true;
	// Codes and links past their expiry aren't worth sending.
	const expired = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'expired', next_attempt_at: null })
		.where('status', '=', 'pending')
		.where('expires_at', 'is not', null)
		.where('expires_at', '<=', t)
		.executeTakeFirst();
	const n = Number(expired.numUpdatedRows ?? 0);
	if (n) emailGivenUp.inc({ status: 'expired' }, n);
	// Mail that's waited a day is given up on, even if nothing could be tried (SMTP removed).
	const old = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'failed', next_attempt_at: null })
		.where('status', '=', 'pending')
		.where(sql<number>`coalesce(retry_base_at, created_at)`, '<', t - OUTBOX.maxAgeMs)
		.executeTakeFirst();
	const o = Number(old.numUpdatedRows ?? 0);
	if (o) emailGivenUp.inc({ status: 'failed' }, o);
	if (n || o) {
		changed = true;
		await clearSensitive(rt);
	}
	return changed;
}

async function runQueue(rt: Runtime, st: WorkerState, now: () => number) {
	let changed = false;
	try {
		do {
			st.again = false;
			const t = now();
			if (await sweep(rt, t)) changed = true;
			const send = sender(rt);
			if (!send) break; // SMTP removed from config: keep them pending until it's back
			if (t < st.pausedUntil) break; // the server is down; the timer comes back later
			const due = await rt.db
				.selectFrom('email_outbox')
				.selectAll()
				.where('status', '=', 'pending')
				.where('next_attempt_at', '<=', t)
				// Soonest-expiring first (a code before a notice), then oldest due.
				.orderBy(sql`expires_at IS NULL`)
				.orderBy('expires_at')
				.orderBy('next_attempt_at')
				.orderBy('created_at')
				.limit(OUTBOX.batch)
				.execute();
			for (const m of due) {
				if (st.stopped) return;
				changed = true;
				const r = await deliverOne(rt, send, m, now);
				if (r === 'server') {
					// Every other message would fail the same way: wait for the server instead.
					st.serverFails++;
					st.pausedUntil = now() + backoff(st.serverFails);
					return;
				}
				if (r === 'sent') st.serverFails = 0;
			}
			if (due.length === OUTBOX.batch) st.again = true;
		} while (st.again && !st.stopped);
	} finally {
		if (changed) rt.bus.publish({ type: 'email-changed' });
	}
}

type OutboxRow = Selectable<DB['email_outbox']>;

async function deliverOne(
	rt: Runtime,
	send: Sender,
	m: OutboxRow,
	now: () => number
): Promise<'sent' | 'failed' | 'server' | 'skipped'> {
	const claimed = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'sending', claimed_at: now() })
		.where('id', '=', m.id)
		.where('status', '=', 'pending')
		.executeTakeFirst();
	if (!Number(claimed.numUpdatedRows ?? 0)) return 'skipped';
	const attempts = m.attempts + 1;
	let error: string | null = null;
	let server = false;
	try {
		const body = unseal(rt, m);
		if (body.text === null) throw new Error('message body is gone');
		await send.sendMail({
			from: rt.config.smtp?.from,
			to: m.to,
			subject: body.subject,
			text: body.text,
			html: body.html ?? undefined
		});
	} catch (e) {
		const err = e as NodeJS.ErrnoException;
		error = err?.message || String(e);
		server = SERVER_ERRORS.has(String(err?.code ?? ''));
		// A rotated password: read it again next time.
		if (err?.code === 'EAUTH') dropTransport(rt);
	}
	const t = now();
	if (!error) {
		await rt.db
			.updateTable('email_outbox')
			.set({
				status: 'sent',
				attempts,
				sent_at: t,
				last_error: null,
				next_attempt_at: null,
				claimed_at: null,
				...(m.sensitive ? BODY_CLEARED : {})
			})
			.where('id', '=', m.id)
			.execute();
		emailSent.inc({ template: m.template });
		rt.log.info({ to: m.to, template: m.template, attempts }, 'email sent');
		return 'sent';
	}
	emailErrors.inc();
	const next = t + backoff(attempts);
	const expired = m.expires_at !== null && next > m.expires_at;
	const giveUp = next - (m.retry_base_at ?? m.created_at) > OUTBOX.maxAgeMs;
	const status = expired ? 'expired' : giveUp ? 'failed' : 'pending';
	await rt.db
		.updateTable('email_outbox')
		.set({
			status,
			attempts,
			last_error: error.slice(0, 500),
			next_attempt_at: status === 'pending' ? next : null,
			claimed_at: null,
			...(m.sensitive && status !== 'pending' ? BODY_CLEARED : {})
		})
		.where('id', '=', m.id)
		.execute();
	if (status !== 'pending') emailGivenUp.inc({ status });
	const log = status === 'failed' ? rt.log.error : rt.log.warn;
	log.call(
		rt.log,
		{ err: error, to: m.to, template: m.template, attempts },
		status === 'pending'
			? `sending email failed; retrying in ${Math.round((next - t) / 1000)}s`
			: status === 'expired'
				? 'sending email failed; its code or link expires before the next try, so it was dropped'
				: 'sending email failed for 24 hours; gave up'
	);
	return server ? 'server' : 'failed';
}

async function clearSensitive(rt: Runtime) {
	await rt.db
		.updateTable('email_outbox')
		.set(BODY_CLEARED)
		.where('sensitive', '=', 1)
		.where('status', 'in', ['sent', 'expired', 'failed'])
		.where((eb) => eb.or([eb('text', 'is not', null), eb('subject', '!=', '')]))
		.execute();
}

/** Fire-and-forget: can't take the process down. */
export function kickEmail(rt: Runtime) {
	deliverEmails(rt).catch((e) => rt.log.error({ err: e }, 'email queue failed'));
}

/**
 * Admin "Retry" on a failed (or expired) mail. False when there's nothing left to send.
 * Queues it again and returns; the worker sends it. The day it may keep trying starts now.
 */
export async function retryEmail(rt: Runtime, id: string): Promise<boolean> {
	const t = Date.now();
	const r = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'pending', next_attempt_at: t, retry_base_at: t, claimed_at: null })
		.where('id', '=', id)
		.where('status', 'in', ['failed', 'expired'])
		.where('text', 'is not', null)
		.where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', t)]))
		.executeTakeFirst();
	const ok = !!Number(r.numUpdatedRows ?? 0);
	if (ok) {
		// Someone's watching: try now rather than after the queue-wide pause.
		worker(rt).pausedUntil = 0;
		rt.bus.publish({ type: 'email-changed' });
		kickEmail(rt);
	}
	return ok;
}

/** Resolves once `p` settles or `ms` have passed. */
export function settleWithin(p: Promise<unknown> | null, ms: number): Promise<void> {
	if (!p) return Promise.resolve();
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		p.then(
			() => {},
			() => {}
		),
		new Promise<void>((r) => (timer = setTimeout(r, ms)))
	]).finally(() => clearTimeout(timer));
}

/** Sends in the background every 15s and right after anything is queued. */
export function startEmailWorker(rt: Runtime) {
	// A crash mid-send leaves rows in `sending`. Each run takes back those whose lease ran out;
	// claims from before this process started are taken back straight away.
	void rt.db
		.updateTable('email_outbox')
		.set({ status: 'pending', claimed_at: null })
		.where('status', '=', 'sending')
		.where((eb) => eb.or([eb('claimed_at', 'is', null), eb('claimed_at', '<', rt.startedAt)]))
		.execute()
		.then(() => kickEmail(rt))
		.catch((e) => rt.log.error({ err: e }, 'email queue failed'));
	const t = setInterval(() => kickEmail(rt), 15_000);
	t.unref();
	rt.hooks.stop.push(async () => {
		clearInterval(t);
		const st = worker(rt);
		st.stopped = true;
		// Let a send in flight finish (and record itself) before the database closes.
		await settleWithin(st.run, OUTBOX.stopWaitMs);
		dropTransport(rt);
	});
}

/** Recent mail for the admin view; bodies are never included. */
export async function emailDeliveries(rt: Runtime, status?: string) {
	let q = rt.db
		.selectFrom('email_outbox')
		.select([
			'id',
			'to',
			'template',
			'subject',
			'status',
			'attempts',
			'next_attempt_at',
			'last_error',
			'created_at',
			'sent_at',
			'expires_at',
			'sensitive',
			(eb) => eb('text', 'is not', null).as('has_body')
		])
		.orderBy('created_at', 'desc')
		.limit(200);
	if (status && ['pending', 'sending', 'sent', 'failed', 'expired'].includes(status))
		q = q.where('status', '=', status);
	const rows = await q.execute();
	const counts = await outboxCounts(rt);
	const now = Date.now();
	return {
		counts,
		rows: rows.map((r) => ({
			id: r.id,
			to: r.to,
			template: r.template,
			// Subjects of code mails carry the code itself.
			subject: r.sensitive ? null : r.subject,
			status: r.status,
			attempts: r.attempts,
			nextAttemptAt: r.next_attempt_at,
			lastError: r.last_error,
			createdAt: r.created_at,
			sentAt: r.sent_at,
			expiresAt: r.expires_at,
			sensitive: !!r.sensitive,
			canRetry:
				(r.status === 'failed' || r.status === 'expired') &&
				!!r.has_body &&
				(r.expires_at === null || r.expires_at > now)
		}))
	};
}

export async function outboxCounts(rt: Runtime): Promise<Record<string, number>> {
	const counts = await rt.db
		.selectFrom('email_outbox')
		.select(['status', rt.db.fn.countAll<number>().as('n')])
		.groupBy('status')
		.execute();
	return Object.fromEntries(counts.map((c) => [c.status, Number(c.n)]));
}

/** Failed mail in the last day, for the Overview: how many, and the latest error. */
export async function emailTrouble(
	rt: Runtime,
	since = Date.now() - 86400e3
): Promise<{ failed: number; lastError: string | null; retrying: number } | null> {
	const failed = await rt.db
		.selectFrom('email_outbox')
		.select([rt.db.fn.countAll<number>().as('n'), rt.db.fn.max('created_at').as('latest')])
		.where('status', '=', 'failed')
		.where('created_at', '>', since)
		.executeTakeFirst();
	// Mail that's been failing for a while (3+ tries) is trouble even before we give up.
	const retrying = await rt.db
		.selectFrom('email_outbox')
		.select(rt.db.fn.countAll<number>().as('n'))
		.where('status', '=', 'pending')
		.where('attempts', '>=', 3)
		.executeTakeFirst();
	const nf = Number(failed?.n ?? 0);
	const nr = Number(retrying?.n ?? 0);
	if (!nf && !nr) return null;
	const last = await rt.db
		.selectFrom('email_outbox')
		.select('last_error')
		.where('last_error', 'is not', null)
		.where((eb) =>
			eb.or([
				eb('status', '=', 'failed'),
				eb.and([eb('status', '=', 'pending'), eb('attempts', '>=', 3)])
			])
		)
		.orderBy('created_at', 'desc')
		.limit(1)
		.executeTakeFirst();
	return { failed: nf, retrying: nr, lastError: last?.last_error ?? null };
}

export async function sendTemplate(
	rt: Runtime,
	userId: string,
	name: string,
	vars: Record<string, unknown>
) {
	const u = await rt.db
		.selectFrom('users')
		.select(['email', 'email_verified', 'name'])
		.where('id', '=', userId)
		.executeTakeFirst();
	if (!u?.email) return false;
	// `vars.name` is the factor's name (e.g. a passkey's); `{{name}}` in templates is the brand.
	const { name: factorName, factor, ...rest } = vars;
	return sendMail(rt, u.email, name, {
		user: u.name.split(' ')[0],
		link: `${rt.config.url}/security`,
		detail: factorName ? ` (${factorName})` : '',
		factor: FACTOR_LABELS[String(factor)] ?? 'sign-in method',
		...rest
	});
}

const FACTOR_LABELS: Record<string, string> = {
	passkey: 'passkey',
	security_key: 'security key',
	totp: 'authenticator app',
	password: 'password',
	app_password: 'app password',
	recovery_codes: 'set of recovery codes'
};
