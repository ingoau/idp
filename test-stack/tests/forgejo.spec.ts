import { test, expect } from '@playwright/test';
import { app, http, passThrough, signInWithPassword } from './helpers';

const GIT = app('git');

test('Forgejo: sign in with idp creates the account from the OIDC claims', async ({ page }) => {
	await page.goto(`${GIT}/user/login`);
	await page.getByRole('link', { name: /Sign in with idp/i }).click();
	await expect(page).toHaveURL(/id\.idp\.localhost:18443\/interaction\//);
	await signInWithPassword(page, 'carol');
	await passThrough(page);
	await expect(page).toHaveURL(new RegExp(`^${GIT}/`));
	// Signed in as carol (auto-registration took preferred_username/nickname).
	const u = (await http(`${GIT}/api/v1/users/carol`)).json();
	expect(u.login).toBe('carol');
	expect(u.full_name).toBe('Carol Coder');
	await page.goto(`${GIT}/user/settings/account`);
	await expect(page.getByText('carol@test.example').first()).toBeVisible();
});
