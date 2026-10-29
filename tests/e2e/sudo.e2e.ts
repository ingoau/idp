import { test, expect } from '@playwright/test';
import { ageSessions, idp, virtualAuthenticator } from './helpers';

// An admin whose sudo window has lapsed asks for something sensitive: the "Quick check"
// prompt appears, the passkey unlocks it, and the original action finishes by itself.
test('expired sudo → Quick check with passkey → action completes without re-clicking', async ({
	page,
	context
}) => {
	const link = /(https?:\/\/\S+\/setup\/\S+)/.exec(idp('admin', 'recover', 'ingo'))![1];
	await virtualAuthenticator(context, page);
	await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: /Create passkey/ }).click();
	await expect(page.getByText(/Got a spare|Passkey made|Good|Hi,/).first()).toBeVisible({
		timeout: 15_000
	});

	// The passkey was used 20 minutes ago: still an admin, but outside the 15-minute sudo window.
	await ageSessions('ingo', 20 * 60e3);
	const expected = idp('secret', 'show', 'forgejo').match(/client_secret\s+(\S+)/)![1];

	await page.goto('/admin/apps/forgejo');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Show', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByText(/Quick check/)).toBeVisible();
	await dialog.getByRole('button', { name: 'Use passkey' }).click();
	await expect(dialog).toBeHidden({ timeout: 15_000 });
	// No second click: the secret is on the page.
	await expect(page.getByText(expected).first()).toBeVisible({ timeout: 10_000 });

	// And the window is open now: the next sensitive action doesn't ask again.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Show', exact: true }).click();
	await expect(page.getByText(expected).first()).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});
