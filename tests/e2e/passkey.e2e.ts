import { test, expect } from '@playwright/test';
import { idp, virtualAuthenticator } from './helpers';

test('setup link → create passkey → sign out → sign in with passkey', async ({ page, context }) => {
	const link = /(https?:\/\/\S+\/setup\/\S+)/.exec(idp('admin', 'recover', 'kai'))![1];
	await virtualAuthenticator(context, page);
	await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: /Create passkey/ }).click();
	// After the passkey: the "Got a spare?" step, or straight to apps.
	await expect(page.getByText(/Got a spare|Passkey made|Good|Hi,/).first()).toBeVisible({
		timeout: 15_000
	});

	await page.goto('/');
	await page.locator('form[action="/signout"] button').first().click();
	await expect(page.getByRole('heading', { name: /signed out/ })).toBeVisible();

	await page.goto('/signin');
	// Passkey autofill (conditional UI) may sign in on its own; otherwise press the button.
	const button = page.getByRole('button', { name: 'Sign in with a passkey' });
	await page.waitForLoadState('networkidle');
	if (await button.isVisible().catch(() => false)) await button.click().catch(() => {});
	await expect(page).toHaveURL('http://localhost:5173/');
	await expect(page.getByText('@kai').first()).toBeAttached();
});
