import { test, expect } from '@playwright/test';
import { ID, enrolPasskey, linkIn, signInWithPassword, waitForMail } from './helpers';

test('email sign-in code from Mailpit', async ({ page }) => {
	await page.goto(`${ID}/signin`);
	await page.locator('#login').fill('bob');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('heading', { name: /Hi again/ }).waitFor();
	await page.waitForLoadState('networkidle');
	const since = Date.now();
	await page.getByRole('button', { name: 'Email me a code instead' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	const mail = await waitForMail('bob@test.example', /sign-in code/, since);
	const code = /\b(\d{6})\b/.exec(mail.subject)![1];
	expect(mail.text).toContain(code);
	await page.waitForLoadState('networkidle');
	await page.locator('input[name="code"]').first().fill(code);
	await expect(page).toHaveURL(`${ID}/`);
	await expect(page.getByText('@bob').first()).toBeAttached();
});

test('password reset link from Mailpit', async ({ page }) => {
	const since = Date.now();
	await page.goto(`${ID}/forgot?login=dana`);
	await page.waitForLoadState('networkidle');
	await page.locator('#login').fill('dana');
	await page.getByRole('button', { name: 'Send reset link' }).click();
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
	const mail = await waitForMail('dana@test.example', /Reset your/, since);
	await page.goto(linkIn(mail.text));
	await expect(page.getByRole('heading', { name: 'Pick a new one' })).toBeVisible();
	await page.waitForLoadState('networkidle');
	await page.locator('#pw').fill('a brand new password');
	await page.locator('#pw2').fill('a brand new password');
	await page.getByRole('button', { name: 'Save and sign in' }).click();
	await expect(page).toHaveURL(`${ID}/`);

	// The new password works, the old one doesn't.
	await page.context().clearCookies();
	await page.goto(`${ID}/signin`);
	await signInWithPassword(page, 'dana', 'a brand new password');
	await expect(page).toHaveURL(`${ID}/`);
	await page.context().clearCookies();
	await page.goto(`${ID}/signin`);
	await page.locator('#login').fill('dana');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.waitForLoadState('networkidle');
	await page.locator('#password').fill('correct horse battery');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText(/didn't match|didn’t match/);
});

test('admin invites someone; the invite email sets up their account', async ({
	page,
	context,
	browser
}) => {
	await enrolPasskey(page, context, 'ada');
	const who = `nina${Date.now() % 100000}`;
	const email = `${who}@test.example`;
	await page.goto(`${ID}/admin/people`);
	await page.getByRole('button', { name: 'Invite someone' }).click();
	await page.locator('#inv-name').fill('Nina Newcomer');
	await page.locator('#inv-user').fill(who);
	await page.locator('#inv-email').fill(email);
	await page.locator('button[aria-pressed]', { hasText: 'family' }).click();
	const since = Date.now();
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	await expect(page.getByText(/Nina’s invited/)).toBeVisible();
	const mail = await waitForMail(email, /set you up on/, since);
	const link = linkIn(mail.text);

	// Nina, in her own browser, picks a password.
	const nina = await browser.newContext({ ignoreHTTPSErrors: true });
	const p = await nina.newPage();
	await p.goto(link);
	await expect(p.getByRole('heading', { name: /G’day, Nina/ })).toBeVisible();
	await p.waitForLoadState('networkidle');
	await p.getByRole('button', { name: 'Use a password instead' }).click();
	await p.locator('#pw').fill('nina has a password');
	await p.locator('#pw2').fill('nina has a password');
	await p.getByRole('button', { name: 'Save and sign in' }).click();
	await expect(p).toHaveURL(`${ID}/`);
	await expect(p.getByText(`@${who}`).first()).toBeAttached();
	await nina.close();
});
