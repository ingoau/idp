import https from 'node:https';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery';
export const ID = 'https://id.idp.localhost:18443';
export const app = (name: string) => `https://${name}.idp.localhost:18443`;
const STACK = path.resolve(import.meta.dirname, '..');

/** docker compose … in the test stack. */
export function dc(...args: string[]): string {
	return execFileSync('docker', ['compose', ...args], {
		cwd: STACK,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe']
	});
}
/** The idp CLI inside the running container. */
export const idp = (...args: string[]) => dc('exec', '-T', 'idp', 'idp', ...args);

/**
 * HTTPS to the stack from Node. Node doesn't resolve *.localhost on every host, so connect to
 * 127.0.0.1 with the right SNI/Host; Caddy's internal CA isn't trusted here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON from various apps
type Json = any;
export function http(
	url: string,
	init: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{
	status: number;
	headers: Record<string, string | string[] | undefined>;
	text: string;
	json: () => Json;
}> {
	return new Promise((resolve, reject) => {
		const req = https.request(
			url,
			{
				method: init.method ?? 'GET',
				headers: init.headers,
				rejectUnauthorized: false,
				lookup: ((_h: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) =>
					opts.all
						? cb(null, [{ address: '127.0.0.1', family: 4 }])
						: cb(null, '127.0.0.1', 4)) as unknown as https.RequestOptions['lookup']
			},
			(res) => {
				let text = '';
				res.setEncoding('utf8');
				res.on('data', (c) => (text += c));
				res.on('end', () =>
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						text,
						json: () => JSON.parse(text)
					})
				);
			}
		);
		req.on('error', reject);
		if (init.body) req.write(init.body);
		req.end();
	});
}

export async function poll<T>(
	fn: () => Promise<T | undefined | null | false>,
	what: string,
	ms = 20_000
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 500));
	}
}

// Mailpit ---------------------------------------------------------------------------------------
type Mail = { ID: string; Subject: string; To: { Address: string }[]; Created: string };
export async function mails(to: string): Promise<Mail[]> {
	const r = await http(`${app('mail')}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
	return (r.json().messages ?? []) as Mail[];
}
/** Wait for a new mail to `to` whose subject matches, sent after `since`; returns its text body. */
export async function waitForMail(
	to: string,
	subject: RegExp,
	since: number
): Promise<{ subject: string; text: string }> {
	const m = await poll(
		async () =>
			(await mails(to)).find(
				(m) => subject.test(m.Subject) && Date.parse(m.Created) >= since - 2000
			),
		`mail to ${to} (${subject})`
	);
	const full = (await http(`${app('mail')}/api/v1/message/${m.ID}`)).json();
	return { subject: m.Subject, text: full.Text as string };
}
export const linkIn = (text: string) => /(https:\/\/\S+\/setup\/\S+)/.exec(text)![1];

// Sign-in ---------------------------------------------------------------------------------------
/** On a sign-in page (/signin, /interaction/…, /fa/start): username → password. */
export async function signInWithPassword(page: Page, user: string, password = PASSWORD) {
	await page.locator('#login').fill(user);
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor();
	await page.waitForLoadState('networkidle');
	await page.locator('#password').fill(password);
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor({ state: 'detached' });
}

/** Click through consent / "Quick one first" (skip) if they appear. */
export async function passThrough(page: Page, steps = 3) {
	for (let i = 0; i < steps; i++) {
		// Apps like Forgejo keep a connection open, so networkidle may never come.
		await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
		const skip = page.getByRole('button', { name: /Skip for now/ });
		const consent = page.getByRole('button', { name: /^Continue to / });
		if (await skip.isVisible().catch(() => false)) await skip.click();
		else if (await consent.isVisible().catch(() => false)) await consent.click();
		else return;
	}
}

export async function signOut(page: Page) {
	await page.goto(`${ID}/`);
	await page.getByRole('button', { name: 'Sign out' }).first().click();
	await expect(page.getByRole('heading', { name: /signed out/ })).toBeVisible();
}

/** Chrome's virtual WebAuthn authenticator (internal, with user verification). */
export async function virtualAuthenticator(context: BrowserContext, page: Page) {
	const cdp = await context.newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true
		}
	});
	return { cdp, authenticatorId };
}

/** Setup link from the CLI → create a passkey; leaves the page signed in (strong). */
export async function enrolPasskey(page: Page, context: BrowserContext, user: string) {
	const link = /(https:\/\/\S+\/setup\/\S+)/.exec(idp('admin', 'recover', user))![1];
	await virtualAuthenticator(context, page);
	await page.goto(link);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: /Create passkey/ }).click();
	await expect(page.getByRole('heading', { name: /Got a spare/ })).toBeVisible();
}
