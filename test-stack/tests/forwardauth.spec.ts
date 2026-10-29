import { test, expect } from '@playwright/test';
import { app, http, signInWithPassword, ID } from './helpers';

const WHOAMI = app('whoami');

test('signed out: browser goes to idp sign-in, API clients get 401', async ({ page }) => {
	const api = await http(`${WHOAMI}/`, { headers: { accept: 'application/json' } });
	expect(api.status).toBe(401);
	const nav = await http(`${WHOAMI}/some/path?x=1`, { headers: { accept: 'text/html' } });
	expect(nav.status).toBe(302);
	expect(nav.headers.location).toMatch(new RegExp(`^${ID}/fa/start\\?rd=`));
	expect(decodeURIComponent(String(nav.headers.location))).toContain(`${WHOAMI}/some/path?x=1`);

	await page.goto(`${WHOAMI}/some/path?x=1`);
	await expect(page).toHaveURL(/id\.idp\.localhost:18443\/fa\/start/);
});

test('signed in: whoami sees the identity headers', async ({ page }) => {
	await page.goto(`${WHOAMI}/hello`);
	await signInWithPassword(page, 'bob');
	await expect(page).toHaveURL(`${WHOAMI}/hello`);
	const body = await page.locator('body').innerText();
	expect(body).toMatch(/^Remote-User: bob$/m);
	expect(body).toMatch(/^Remote-Email: bob@test\.example$/m);
	expect(body).toMatch(/^Remote-Name: Bob Builder$/m);
	expect(body).toMatch(/^Remote-Groups: .*family/m);
	expect(body).toMatch(/^Remote-User-Id: [0-9a-f-]{36}$/m);
	// Headers a client sends itself must not survive.
	const spoof = await page.evaluate(() =>
		fetch('/', { headers: { 'Remote-User': 'ada' } }).then((r) => r.text())
	);
	expect(spoof).toMatch(/^Remote-User: bob$/m);
	expect(spoof).not.toMatch(/^Remote-User: ada$/m);
});

test('signed in without access: no-access page', async ({ page }) => {
	await page.goto(`${WHOAMI}/`);
	await signInWithPassword(page, 'eve');
	await expect(page.getByRole('heading', { name: 'Not this one' })).toBeVisible();
	await expect(page.getByText(/doesn’t have access to Who am I/)).toBeVisible();
	// Coming back later still lands on the same answer.
	await page.goto(`${WHOAMI}/`);
	await expect(page.getByRole('heading', { name: 'Not this one' })).toBeVisible();
});
