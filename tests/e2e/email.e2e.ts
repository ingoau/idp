// Every email template against a real SMTP server (Mailpit), on a second dev instance with
// its own config (dev config + smtp) and freshly seeded data.
// Needs IDP_E2E_SMTP_PORT (Mailpit's SMTP port on 127.0.0.1) and IDP_E2E_MAILPIT_URL (its web/API URL);
// skipped otherwise. CI runs Mailpit as a service.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gotoOk, idpWith, PASSWORD, virtualAuthenticator, stopServer } from './helpers';

const SMTP_PORT = process.env.IDP_E2E_SMTP_PORT;
const MAILPIT = process.env.IDP_E2E_MAILPIT_URL?.replace(/\/$/, '');
const PORT = Number(process.env.IDP_E2E_EMAIL_PORT ?? 5194);
const BASE = `http://localhost:${PORT}`;

test.skip(!SMTP_PORT || !MAILPIT, 'set IDP_E2E_SMTP_PORT and IDP_E2E_MAILPIT_URL (Mailpit) to run');
test.describe.configure({ mode: 'serial' });

let dir: string;
let env: Record<string, string>;
let server: ChildProcess | undefined;

interface Mail {
	ID: string;
	Subject: string;
	To: { Address: string }[];
}

async function mailTo(
	to: string,
	subject: RegExp,
	timeout = 15_000
): Promise<{ subject: string; text: string; html: string }> {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const list = (await (await fetch(`${MAILPIT}/api/v1/messages?limit=100`)).json()) as {
			messages: Mail[];
		};
		const m = list.messages.find(
			(x) =>
				x.To.some((t) => t.Address.toLowerCase() === to.toLowerCase()) && subject.test(x.Subject)
		);
		if (m) {
			const full = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
				Text: string;
				HTML: string;
			};
			return { subject: m.Subject, text: full.Text, html: full.HTML };
		}
		await new Promise((r) => setTimeout(r, 300));
	}
	throw new Error(`no email to ${to} matching ${subject}`);
}

const code = (text: string) => /\b(\d{6})\b/.exec(text)![1];
const link = (text: string) => /(https?:\/\/\S+)/.exec(text)![1];

async function typeCode(page: Page, value: string) {
	// Wait for hydration: the plain no-JS input is swapped for the six boxes.
	await page.waitForLoadState('networkidle');
	const input = page.locator('input[data-pin-input-input]').first();
	await input.waitFor({ state: 'attached' });
	await input.focus();
	await input.pressSequentially(value);
}

test.beforeAll(async () => {
	test.setTimeout(120_000);
	await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' });
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-e2e-email-'));
	const config = path.join(dir, 'config.d');
	fs.cpSync('dev/config.d', config, { recursive: true });
	fs.rmSync(path.join(config, 'ldap.yaml')); // the main dev server has the LDAP port
	const main = path.join(config, 'idp.yaml');
	fs.writeFileSync(
		main,
		fs.readFileSync(main, 'utf8').replace(/url: http:\/\/localhost:5173/, `url: ${BASE}`)
	);
	fs.writeFileSync(
		path.join(config, 'smtp.yaml'),
		`version: 1\nsmtp:\n  host: 127.0.0.1\n  port: ${SMTP_PORT}\n  from: Wolf Lab <idp@home.example>\n`
	);
	env = { IDP_CONFIG_DIR: config, IDP_DATA_DIR: path.join(dir, 'data') };
	execFileSync('npx', ['tsx', 'scripts/seed.ts'], {
		env: { ...process.env, ...env, IDP_DEV_URL: BASE },
		stdio: 'ignore'
	});
	const log = fs.openSync(path.join(dir, 'server.log'), 'a');
	server = spawn('npx', ['vite', 'dev', '--bypass-lock', '--port', String(PORT)], {
		env: { ...process.env, ...env, IDP_DEV_URL: BASE },
		stdio: ['ignore', log, log],
		detached: true
	});
	const end = Date.now() + 60_000;
	while (
		Date.now() < end &&
		!(await fetch(`${BASE}/health`)
			.then((r) => r.ok)
			.catch(() => false))
	)
		await new Promise((r) => setTimeout(r, 250));
});

test.afterAll(async () => {
	await stopServer(server);
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('password reset email', async ({ page }) => {
	await gotoOk(page, `${BASE}/forgot`);
	await page.waitForLoadState('networkidle');
	await page.locator('input[name="login"]').fill('priya');
	await page.getByRole('button', { name: 'Send reset link' }).click();
	const m = await mailTo('priya@example.com', /Reset your Wolf Lab password/);
	expect(m.text).toContain('Hi Priya');
	expect(m.html).toContain('Open link');
	const res = await gotoOk(page, link(m.text));
	expect(res?.status()).toBe(200);
});

test('sign-in code email, then verify-email, factor-added and join-request notices', async ({
	page,
	context
}) => {
	await virtualAuthenticator(context, page);
	// Email sign-in code.
	await gotoOk(page, `${BASE}/signin`);
	await page.waitForLoadState('networkidle');
	await page.fill('#login', 'sam');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('button', { name: 'Email me a code instead' }).first().click();
	await expect(page.getByText('Check your email')).toBeVisible();
	const login = await mailTo('sam@example.com', /Your Wolf Lab sign-in code: \d{6}/);
	expect(login.text).toContain('Hi Sam');
	await typeCode(page, code(login.subject));
	await expect(page.getByText('Check your email')).toBeHidden({ timeout: 15_000 });

	// A new passkey: portal notice and email (the subject names the site, the body the passkey).
	await gotoOk(page, `${BASE}/security/passkey`);
	await page.waitForLoadState('networkidle');
	if (page.url().includes('/signin')) {
		// Adding a factor may want the password first.
		await page.fill('#password', PASSWORD);
		await page.getByRole('button', { name: 'Sign in', exact: true }).click();
		await page.waitForURL(/\/security\/passkey/);
	}
	await page.getByRole('button', { name: 'Make a passkey' }).click();
	const added = await mailTo('sam@example.com', /New sign-in method/);
	expect(added.subject).toBe('New sign-in method on your Wolf Lab account');
	expect(added.text).toMatch(/A new passkey was added to your account \(.+\)\./);

	// Asking to join a group emails the admins (book-club has no managers).
	await gotoOk(page, `${BASE}/groups`);
	await page.waitForLoadState('networkidle');
	const row = page.locator('form').filter({ has: page.locator('input[value="book-club"]') });
	await row.getByRole('button', { name: 'Ask to join' }).click();
	const join = await mailTo('ingo@home.example', /Sam Miller wants to join book-club/);
	expect(join.text).toContain('Hi Ingo');
	expect(join.text).toContain(`${BASE}/groups`);

	// Changing the email address sends a code to the new one.
	await gotoOk(page, `${BASE}/profile`);
	await page.waitForLoadState('networkidle');
	await page.fill('#email', 'sam.new@example.com');
	await page.getByRole('button', { name: 'Save changes' }).click();
	const verify = await mailTo('sam.new@example.com', /Confirm your email for Wolf Lab/);
	expect(verify.text).toContain('Hi Sam');
	await expect(page.getByText(/We sent a 6-digit code to/)).toBeVisible();
	await typeCode(page, code(verify.text));
	await page.getByRole('button', { name: 'Confirm' }).click();
	await expect(page.getByText(/We sent a 6-digit code to/)).toBeHidden();
	await expect(page.locator('#email')).toHaveValue('sam.new@example.com');
	await expect(page.getByText('Verified', { exact: true })).toBeVisible();
});

test('invite email from the admin UI', async ({ page, context }) => {
	await virtualAuthenticator(context, page);
	const setup = /(https?:\/\/\S+\/setup\/\S+)/.exec(idpWith(env, 'admin', 'recover', 'ingo'))![1];
	await gotoOk(page, setup);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: /Create passkey/ }).click();
	await expect(page.getByText(/Got a spare|Passkey made|Good|Hi,/).first()).toBeVisible({
		timeout: 15_000
	});

	await gotoOk(page, `${BASE}/admin/people`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Invite someone' }).click();
	await page.fill('#inv-name', 'Lee Park');
	await page.fill('#inv-user', 'lee');
	await page.fill('#inv-email', 'lee@example.com');
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	const inv = await mailTo('lee@example.com', /Ingo set you up on Wolf Lab/);
	expect(inv.text).toContain('Hi Lee');
	const res = await gotoOk(page, link(inv.text));
	expect(res?.status()).toBe(200);

	// The outbox view lists what was sent, without the codes and links inside.
	await gotoOk(page, `${BASE}/admin/activity/email`);
	await expect(page.getByRole('heading', { name: 'Emails' })).toBeVisible();
	await expect(page.getByText('Invite', { exact: true }).first()).toBeVisible();
	await expect(page.getByText('to lee@example.com').first()).toBeVisible();
	const body = await page.locator('main').innerText();
	expect(body).not.toContain(link(inv.text));
	expect(body).not.toMatch(/sign-in code: \d{6}/);
});
