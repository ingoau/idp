import { execFileSync, type ChildProcess } from 'node:child_process';
import type { Page, BrowserContext } from '@playwright/test';

export const PASSWORD = 'correct horse battery';
const env = { ...process.env, IDP_CONFIG_DIR: 'dev/config.d', IDP_DATA_DIR: 'dev/data' };

export function idp(...args: string[]): string {
	return idpWith({}, ...args);
}

/** The CLI against another instance (`IDP_CONFIG_DIR` / `IDP_DATA_DIR` overrides). */
export function idpWith(extra: Record<string, string>, ...args: string[]): string {
	return execFileSync('npx', ['tsx', 'src/cli/idp.ts', ...args], {
		env: { ...env, ...extra },
		encoding: 'utf8'
	});
}

export async function signInWithPassword(page: Page, user: string) {
	await page.fill('#login', user);
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor();
	await page.waitForLoadState('networkidle');
	await page.fill('#password', PASSWORD);
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor({ state: 'detached' });
}

/**
 * page.goto that retries a 5xx: the dev server can answer one request with a 500 while Vite
 * reloads modules that changed on disk.
 */
export async function gotoOk(page: Page, url: string, tries = 4) {
	for (let i = 1; ; i++) {
		const res = await page.goto(url);
		if (!res || res.status() < 500 || i >= tries) return res;
		await page.waitForTimeout(1000);
	}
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

/** Click through "Quick one first" (skip) and consent screens, if they appear. */
export async function passThrough(page: Page, steps = 3) {
	for (let i = 0; i < steps; i++) {
		await page.waitForLoadState('networkidle').catch(() => {});
		const skip = page.getByRole('button', { name: /Skip for now/ });
		const consent = page.getByRole('button', { name: /^Continue to / });
		if (await skip.isVisible().catch(() => false)) await skip.click();
		else if (await consent.isVisible().catch(() => false)) await consent.click();
		else return;
	}
}

/** Pretend a person's sign-in factors happened `ms` ago (e.g. to let the sudo window lapse). */
export async function ageSessions(username: string, ms: number, dataDir = 'dev/data') {
	const { default: Database } = await import('better-sqlite3');
	const db = new Database(`${dataDir}/idp.db`);
	try {
		const rows = db
			.prepare(
				'SELECT s.id, s.factors FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = ? AND s.revoked_at IS NULL'
			)
			.all(username) as { id: string; factors: string }[];
		const upd = db.prepare('UPDATE sessions SET factors = ?, sudo_until = NULL WHERE id = ?');
		for (const r of rows)
			upd.run(
				JSON.stringify(
					(JSON.parse(r.factors) as { at: number }[]).map((f) => ({ ...f, at: f.at - ms }))
				),
				r.id
			);
	} finally {
		db.close();
	}
}

/** Stop a detached server started with spawn(…, { detached: true }): TERM its group, then KILL. */
export async function stopServer(child: ChildProcess | undefined, graceMs = 5000) {
	const pid = child?.pid;
	if (!pid) return;
	const alive = () => {
		try {
			process.kill(-pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	try {
		process.kill(-pid, 'SIGTERM');
	} catch {
		return;
	}
	const end = Date.now() + graceMs;
	while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
	if (alive()) process.kill(-pid, 'SIGKILL');
}
