// Email is optional throughout. Templates are plain text with {{placeholders}}; a file
// templates/<name>.txt next to config.d overrides the built-in one. The HTML version is
// generated from the text using the brand colours.
import fs from 'node:fs';
import path from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Runtime } from '../runtime.ts';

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

export async function sendMail(
	rt: Runtime,
	to: string,
	name: string,
	vars: Record<string, unknown>
) {
	const t = transporter(rt);
	if (!t) return false;
	const tpl = template(rt, name);
	const all = { name: rt.config.branding.name, ...vars };
	const text = fill(tpl.body, all);
	const message = {
		from: rt.config.smtp!.from,
		to,
		subject: fill(tpl.subject, all),
		text,
		html: html(rt, text)
	};
	try {
		await t.sendMail(message);
	} catch (e) {
		// One more try in the background; the caller still hears about the failure now.
		rt.log.warn({ err: e, to, template: name }, 'sending email failed; retrying once');
		const timer = setTimeout(() => {
			Promise.resolve()
				.then(() => transporter(rt)?.sendMail(message))
				.then(() => rt.log.info({ to, template: name }, 'email sent on retry'))
				.catch((err) => rt.log.error({ err, to, template: name }, 'sending email failed'));
		}, RETRY_MS);
		timer.unref?.();
		throw e;
	}
	rt.log.info({ to, template: name }, 'email sent');
	return true;
}

const RETRY_MS = 30_000;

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
