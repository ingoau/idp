import { test, expect } from '@playwright/test';
import { ID, enrolPasskey, signOut } from './helpers';

test('passkey: setup link → create passkey → sign out → sign in with passkey', async ({
	page,
	context
}) => {
	await enrolPasskey(page, context, 'pat');
	await signOut(page);
	await page.goto(`${ID}/signin`);
	await page.waitForLoadState('networkidle');
	// Conditional UI may sign in on its own; otherwise press the button.
	const button = page.getByRole('button', { name: 'Sign in with a passkey' });
	if (await button.isVisible().catch(() => false)) await button.click().catch(() => {});
	await expect(page).toHaveURL(`${ID}/`);
	await expect(page.getByText('@pat').first()).toBeAttached();
});
