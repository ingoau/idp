// Email is optional throughout. Templates are plain text with {{placeholders}}; a file
// templates/<name>.txt next to config.d overrides the built-in one. The HTML version is
// generated from the text using the brand colours. Mail is rendered when asked for and queued
// in email_outbox; a background worker sends it, retrying with backoff for up to 24 hours.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Selectable } from 'kysely';
import type { Runtime } from '../runtime.ts';
import type { DB } from '../db/schema.ts';
import { EMAIL_CODE_TTL } from '../auth/factors.ts';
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

function transporter(rt: Runtime): Transporter | null {
	const smtp = rt.config.smtp;
	if (!smtp) return null;
	const cache = rt.feature('email.transport', () => ({ key: '', t: null as Transporter | null }));
	const key = JSON.stringify(smtp);
	if (cache.key !== key) {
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
			// A slow or dead mail server mustn't hold a sign-in for minutes.
			connectionTimeout: 10_000,
			greetingTimeout: 10_000,
			socketTimeout: 15_000
		});
		cache.key = key;
	}
	return cache.t;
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
	batch: 50
};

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
	const now = Date.now();
	const ttl = DEFAULT_TTL[name];
	const expiresAt =
		opts.expiresAt !== undefined ? opts.expiresAt : ttl !== undefined ? now + ttl : null;
	await rt.db
		.insertInto('email_outbox')
		.values({
			id: crypto.randomUUID(),
			to,
			template: name,
			subject: fill(tpl.subject, all),
			text,
			html: html(rt, text),
			status: 'pending',
			attempts: 0,
			next_attempt_at: now,
			last_error: null,
			created_at: now,
			sent_at: null,
			expires_at: expiresAt,
			sensitive: (opts.sensitive ?? SENSITIVE.has(name)) ? 1 : 0
		})
		.execute();
	emailQueued.inc({ template: name });
	rt.bus.publish({ type: 'email-changed' });
	kickEmail(rt);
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

const BODY_CLEARED = { text: null, html: null } as const;

/**
 * Send what's due. Single-flight: a call while a run is going makes it go round once more, and
 * resolves when that run is done.
 */
export function deliverEmails(rt: Runtime, now: () => number = Date.now): Promise<void> {
	const st = rt.feature('email.worker', () => ({
		run: null as Promise<void> | null,
		again: false
	}));
	if (st.run) {
		st.again = true;
		return st.run;
	}
	st.run = runQueue(rt, st, now).finally(() => (st.run = null));
	return st.run;
}

async function runQueue(rt: Runtime, st: { again: boolean }, now: () => number) {
	let changed = false;
	try {
		do {
			st.again = false;
			// Codes and links past their expiry aren't worth sending.
			const t = now();
			const expired = await rt.db
				.updateTable('email_outbox')
				.set({ status: 'expired', next_attempt_at: null })
				.where('status', '=', 'pending')
				.where('expires_at', 'is not', null)
				.where('expires_at', '<=', t)
				.executeTakeFirst();
			const n = Number(expired.numUpdatedRows ?? 0);
			if (n) {
				changed = true;
				emailGivenUp.inc({ status: 'expired' }, n);
				await clearSensitive(rt);
			}
			const send = sender(rt);
			if (!send) break; // SMTP removed from config: keep them pending until it's back
			const due = await rt.db
				.selectFrom('email_outbox')
				.selectAll()
				.where('status', '=', 'pending')
				.where('next_attempt_at', '<=', t)
				.orderBy('next_attempt_at')
				.orderBy('created_at')
				.limit(OUTBOX.batch)
				.execute();
			for (const m of due) {
				changed = true;
				await deliverOne(rt, send, m, now);
			}
			if (due.length === OUTBOX.batch) st.again = true;
		} while (st.again);
	} finally {
		if (changed) rt.bus.publish({ type: 'email-changed' });
	}
}

type OutboxRow = Selectable<DB['email_outbox']>;

async function deliverOne(rt: Runtime, send: Sender, m: OutboxRow, now: () => number) {
	const claimed = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'sending' })
		.where('id', '=', m.id)
		.where('status', '=', 'pending')
		.executeTakeFirst();
	if (!Number(claimed.numUpdatedRows ?? 0)) return;
	const attempts = m.attempts + 1;
	let error: string | null = null;
	try {
		if (m.text === null) throw new Error('message body is gone');
		await send.sendMail({
			from: rt.config.smtp?.from,
			to: m.to,
			subject: m.subject,
			text: m.text,
			html: m.html ?? undefined
		});
	} catch (e) {
		error = (e as Error)?.message || String(e);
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
				...(m.sensitive ? BODY_CLEARED : {})
			})
			.where('id', '=', m.id)
			.execute();
		emailSent.inc({ template: m.template });
		rt.log.info({ to: m.to, template: m.template, attempts }, 'email sent');
		return;
	}
	emailErrors.inc();
	const next = t + Math.min(OUTBOX.firstRetryMs * 2 ** (attempts - 1), OUTBOX.maxRetryMs);
	const expired = m.expires_at !== null && next > m.expires_at;
	const giveUp = next - m.created_at > OUTBOX.maxAgeMs;
	const status = expired ? 'expired' : giveUp ? 'failed' : 'pending';
	await rt.db
		.updateTable('email_outbox')
		.set({
			status,
			attempts,
			last_error: error.slice(0, 500),
			next_attempt_at: status === 'pending' ? next : null,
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
}

async function clearSensitive(rt: Runtime) {
	await rt.db
		.updateTable('email_outbox')
		.set(BODY_CLEARED)
		.where('sensitive', '=', 1)
		.where('status', 'in', ['sent', 'expired', 'failed'])
		.where('text', 'is not', null)
		.execute();
}

/** Fire-and-forget: can't take the process down. */
export function kickEmail(rt: Runtime) {
	deliverEmails(rt).catch((e) => rt.log.error({ err: e }, 'email queue failed'));
}

/** Admin "Retry" on a failed (or expired) mail. False when there's nothing left to send. */
export async function retryEmail(rt: Runtime, id: string): Promise<boolean> {
	const r = await rt.db
		.updateTable('email_outbox')
		.set({ status: 'pending', next_attempt_at: Date.now(), created_at: Date.now() })
		.where('id', '=', id)
		.where('status', 'in', ['failed', 'expired'])
		.where('text', 'is not', null)
		.where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', Date.now())]))
		.executeTakeFirst();
	const ok = !!Number(r.numUpdatedRows ?? 0);
	if (ok) {
		rt.bus.publish({ type: 'email-changed' });
		await deliverEmails(rt);
	}
	return ok;
}

/** Sends in the background every 15s and right after anything is queued. */
export function startEmailWorker(rt: Runtime) {
	// A crash mid-send leaves rows in `sending`: try them again (one process owns the queue).
	void rt.db
		.updateTable('email_outbox')
		.set({ status: 'pending' })
		.where('status', '=', 'sending')
		.execute()
		.then(() => kickEmail(rt))
		.catch((e) => rt.log.error({ err: e }, 'email queue failed'));
	const t = setInterval(() => kickEmail(rt), 15_000);
	t.unref();
	rt.hooks.stop.push(() => clearInterval(t));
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
