// Enrolment and step-up after the factor-change hardening (S6): an app that needs a passkey
// asks once and the new passkey finishes the sign-in; a stale session re-confirms before
// changing factors; a stale strong sign-in steps up with the passkey.
import { test, expect, type Page } from '@playwright/test';
import { ageSessions, passThrough, signInWithPassword, virtualAuthenticator } from './helpers';

const VAULT_CB = 'http://vault.localhost:5174/identity/connect/oidc-signin';
const vaultAuth = () =>
	`/oidc/auth?client_id=vaultwarden&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(VAULT_CB)}&state=s&nonce=n&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`;

/** A throwaway account in `family` with the seeded password (copied from sam). */
async function freshUser(): Promise<string> {
	const { default: Database } = await import('better-sqlite3');
	const db = new Database('dev/data/idp.db');
	try {
		const name = `f1${Date.now().toString(36)}`;
		const sam = db.prepare('SELECT password_hash FROM users WHERE username = ?').get('sam') as {
			password_hash: string;
		};
		const id = crypto.randomUUID();
		const now = Date.now();
		db.prepare(
			`INSERT INTO users (id, username, name, password_hash, password_set_at, created_at, last_seen_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`
		).run(id, name, `F1 ${name}`, sam.password_hash, now, now, now);
		db.prepare(
			`INSERT INTO memberships (user_id, group_key, source, added_at) VALUES (?, 'family', 'e2e', ?)`
		).run(id, now);
		return name;
	} finally {
		db.close();
	}
}

function catchCallback(page: Page) {
	const seen = { code: null as string | null };
	page.on('request', (r) => {
		if (r.url().startsWith(VAULT_CB)) seen.code = new URL(r.url()).searchParams.get('code');
	});
	return seen;
}

test('an app that needs a passkey asks once, and the new passkey finishes the sign-in', async ({
	page,
	context
}) => {
	const user = await freshUser();
	await virtualAuthenticator(context, page);
	const seen = catchCallback(page);
	await page.goto(vaultAuth());
	await signInWithPassword(page, user);
	// Straight to Vaultwarden's own set-up: no generic "Quick one first" before it.
	await expect(page.getByRole('heading', { name: 'One more step' })).toBeVisible();
	await expect(page.getByText(/needs a passkey/)).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Quick one first' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Set up passkey' }).click();
	await expect(page.getByRole('heading', { name: 'Passkey made' })).toBeVisible();
	await page.getByRole('button', { name: 'Save' }).click();
	await passThrough(page);
	await expect.poll(() => seen.code, { timeout: 15_000 }).not.toBeNull();

	// 13 hours later Vaultwarden (max_age 12h) asks again, and the passkey does it.
	await ageSessions(user, 13 * 3600e3);
	const again = catchCallback(page);
	await page.goto(vaultAuth());
	const usePasskey = page.getByRole('button', { name: /passkey/i }).first();
	await expect(usePasskey).toBeVisible();
	await page.waitForLoadState('networkidle');
	await usePasskey.click();
	await passThrough(page);
	await expect.poll(() => again.code, { timeout: 15_000 }).not.toBeNull();
	// "Don't ask again" was ticked the first time: no second consent screen.
	await expect(page.getByRole('heading', { name: 'Okay to share this?' })).toHaveCount(0);
});

test('a stale session confirms again before changing factors', async ({ page }) => {
	const user = await freshUser();
	await page.goto('/signin');
	await signInWithPassword(page, user);
	await page.goto('/security/totp');
	await expect(page).toHaveURL(/\/security\/totp/);
	await ageSessions(user, 24 * 3600e3);
	await page.goto('/security/totp');
	await expect(page).toHaveURL(/\/signin\?.*fresh=1/);
	await page.fill('#password', 'correct horse battery');
	await page.getByRole('button', { name: 'Confirm' }).click();
	await passThrough(page);
	await expect(page).toHaveURL(/\/security\/totp/);
});
