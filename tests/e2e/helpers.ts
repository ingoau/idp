import { execFileSync } from 'node:child_process';
import type { Page, BrowserContext } from '@playwright/test';

export const PASSWORD = 'correct horse battery';
const env = { ...process.env, IDP_CONFIG_DIR: 'dev/config.d', IDP_DATA_DIR: 'dev/data' };

export function idp(...args: string[]): string {
	return execFileSync('npx', ['tsx', 'src/cli/idp.ts', ...args], { env, encoding: 'utf8' });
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

/** Chrome's virtual WebAuthn authenticator (internal, with user verification). */
export async function virtualAuthenticator(context: BrowserContext, page: Page) {
	const cdp = await context.newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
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
