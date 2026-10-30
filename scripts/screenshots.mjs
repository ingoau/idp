// Captures the main screens into docs/screenshots. Needs the dev server and seeded data.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const BASE = 'http://localhost:5173';
const OUT = 'docs/screenshots';
fs.mkdirSync(OUT, { recursive: true });
const env = { ...process.env, IDP_CONFIG_DIR: 'dev/config.d', IDP_DATA_DIR: 'dev/data' };
const cli = (...a) =>
	execFileSync('npx', ['tsx', 'src/cli/idp.ts', ...a], { env, encoding: 'utf8' });

const browser = await chromium.launch();

async function context(opts = {}, webauthn = false) {
	const ctx = await browser.newContext({
		viewport: { width: 1280, height: 900 },
		deviceScaleFactor: 1,
		...opts
	});
	const page = await ctx.newPage();
	if (!webauthn) return { ctx, page };
	const cdp = await ctx.newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true
		}
	});
	return { ctx, page };
}
async function shot(page, name, path, { full = true, wait = 700 } = {}) {
	if (path) await page.goto(BASE + path, { waitUntil: 'networkidle' });
	await page.waitForTimeout(wait);
	await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
	console.log('·', name);
}
async function password(page, user) {
	await page.goto(BASE + '/signin', { waitUntil: 'networkidle' });
	await page.fill('#login', user);
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor();
	await page.waitForLoadState('networkidle');
	await page.fill('#password', 'correct horse battery');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor({ state: 'detached' });
}

// Signed out
{
	const { ctx, page } = await context();
	await shot(page, '01-sign-in', '/signin');
	await page.fill('#login', 'sam');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.waitForLoadState('networkidle');
	await page.fill('#password', 'not it');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await shot(page, '02-wrong-password', null);
	await shot(page, '03-forgot-password', '/forgot');
	await ctx.close();
}

// Sam: password only → step-up, consent, no access
{
	const { ctx, page } = await context();
	await password(page, 'sam');
	const pkce =
		'code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=s&nonce=n';
	await page.goto(
		`${BASE}/oidc/auth?client_id=home-assistant&response_type=code&scope=openid%20profile&redirect_uri=${encodeURIComponent('http://ha.localhost:5174/auth/oidc/callback')}&${pkce}`,
		{ waitUntil: 'networkidle' }
	);
	await shot(page, '04-enrol-quick-one-first', null);
	const skip = page.getByRole('button', { name: /Skip for now/ });
	if (await skip.isVisible()) await skip.click();
	await page.waitForLoadState('networkidle');
	await shot(page, '05-step-up', null);
	await page.goto(
		`${BASE}/oidc/auth?client_id=mealie&response_type=code&scope=openid%20profile%20email%20groups&redirect_uri=${encodeURIComponent('http://food.localhost:5174/login')}&${pkce}`,
		{ waitUntil: 'networkidle' }
	);
	await shot(page, '06-consent', null);
	await page.goto(
		`${BASE}/oidc/auth?client_id=grafana&response_type=code&scope=openid&redirect_uri=${encodeURIComponent('http://grafana.localhost:5174/login/generic_oauth')}&${pkce}`,
		{ waitUntil: 'networkidle' }
	);
	await shot(page, '07-no-access', null);
	await ctx.close();
}

// Ingo: give him a passkey via a recovery link, then the portal and admin
const link = /(https?:\/\/\S+\/setup\/\S+)/
	.exec(cli('admin', 'recover', 'ingo'))[1]
	.replace(/^https?:\/\/[^/]+/, '');
for (const scheme of ['light', 'dark']) {
	const { ctx, page } = await context({ colorScheme: scheme }, true);
	if (scheme === 'light') {
		await page.goto(BASE + link, { waitUntil: 'networkidle' });
		await shot(page, '08-setup-link', null);
		await page.getByRole('button', { name: /Create passkey/ }).click();
		await page.waitForTimeout(2500);
		await shot(page, '09-after-passkey', null);
	} else {
		await page.goto(BASE + '/signin', { waitUntil: 'networkidle' });
		// A fresh virtual authenticator has no passkey; use the recovery link again.
		const l2 = /(https?:\/\/\S+\/setup\/\S+)/
			.exec(cli('admin', 'recover', 'ingo'))[1]
			.replace(/^https?:\/\/[^/]+/, '');
		await page.goto(BASE + l2, { waitUntil: 'networkidle' });
		await page.getByRole('button', { name: /Create passkey/ }).click();
		await page.waitForTimeout(2500);
	}
	const s = scheme === 'dark' ? '-dark' : '';
	await shot(page, `10-apps${s}`, '/');
	if (scheme === 'dark') {
		await shot(page, `22-admin-overview${s}`, '/admin');
		await ctx.close();
		continue;
	}
	await shot(page, '11-groups', '/groups');
	await shot(page, '12-profile', '/profile');
	await shot(page, '13-security', '/security');
	await shot(page, '14-recovery-codes', '/security/recovery');
	await shot(page, '15-authenticator-app', '/security/totp');
	await shot(page, '20-admin-overview', '/admin');
	await shot(page, '21-admin-people', '/admin/people');
	const sam = await page
		.locator('a[href*="/admin/people/"]')
		.filter({ hasText: 'Sam' })
		.first()
		.getAttribute('href')
		.catch(() => null);
	if (sam) await shot(page, '23-admin-person', sam);
	await shot(page, '24-admin-groups', '/admin/groups');
	await shot(page, '25-admin-group', '/admin/groups/community-organisers');
	await shot(page, '26-admin-apps', '/admin/apps');
	await shot(page, '27-admin-app', '/admin/apps/immich');
	await shot(page, '28-admin-activity', '/admin/activity');
	await shot(page, '29-admin-config', '/admin/config');
	await page.goto(BASE + '/admin/people', { waitUntil: 'networkidle' });
	await page.keyboard.press('Control+k');
	await page.keyboard.type('jor');
	await shot(page, '30-admin-command-palette', null, { full: false });
	await page.keyboard.press('Escape');
	await shot(page, '31-redirect-blocked-admin', '/error/redirect?ref=7F3A-91C2');
	await ctx.close();
}

// Mobile
{
	const { ctx, page } = await context({
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: 2,
		isMobile: true,
		hasTouch: true
	});
	await password(page, 'alex');
	const skip = page.getByRole('button', { name: /Skip for now/ });
	if (await skip.isVisible().catch(() => false)) await skip.click();
	await shot(page, '40-mobile-apps', '/', { full: false });
	await shot(page, '41-mobile-security', '/security', { full: false });
	await ctx.close();
}

// Signed out
{
	const { ctx, page } = await context();
	await shot(page, '50-signed-out', '/signed-out?apps=5');
	await shot(page, '51-not-found', '/no-such-page');
	await ctx.close();
}
await browser.close();
