import { test, expect } from '@playwright/test';
import { app, http, passThrough, signInWithPassword } from './helpers';

const GRAFANA = app('grafana');
const admin = { authorization: 'Basic ' + Buffer.from('admin:stack-admin-pw').toString('base64') };

async function grafanaUser(login: string) {
	const r = await http(`${GRAFANA}/api/users/lookup?loginOrEmail=${login}`, { headers: admin });
	return r.status === 200 ? r.json() : null;
}
async function orgRole(login: string) {
	const users = (await http(`${GRAFANA}/api/org/users`, { headers: admin })).json() as {
		login: string;
		role: string;
	}[];
	return users.find((u) => u.login === login)?.role;
}

async function signInToGrafana(page: import('@playwright/test').Page, user: string) {
	await page.goto(`${GRAFANA}/login`);
	await page.getByRole('link', { name: /Sign in with idp/ }).click();
	await expect(page).toHaveURL(/id\.idp\.localhost:18443\/interaction\//);
	await signInWithPassword(page, user);
	// First time: the consent screen names the app.
	await expect(page.getByRole('heading', { name: /Okay to share/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Continue to Grafana' })).toBeVisible();
	await passThrough(page);
	await expect(page).toHaveURL(new RegExp(`^${GRAFANA}/`));
	await expect(page.getByText(/Welcome to Grafana|Home/).first()).toBeVisible();
}

test('Grafana: viewer from the family group, with name and email from idp', async ({ page }) => {
	await signInToGrafana(page, 'bob');
	const u = await grafanaUser('bob');
	expect(u).toMatchObject({ login: 'bob', email: 'bob@test.example', name: 'Bob Builder' });
	expect(await orgRole('bob')).toBe('Viewer');
});

test('Grafana: admin role mapped from the grafana-admins group', async ({ page }) => {
	await page.goto(`${GRAFANA}/login`);
	await page.getByRole('link', { name: /Sign in with idp/ }).click();
	await signInWithPassword(page, 'ada');
	// ada is an admin, so idp may first ask for a passkey ("Quick one first", skippable in the grace period).
	await passThrough(page, 4);
	await expect(page).toHaveURL(new RegExp(`^${GRAFANA}/`));
	const u = await grafanaUser('ada');
	expect(u).toMatchObject({ login: 'ada', email: 'ada@test.example', name: 'Ada Admin' });
	expect(await orgRole('ada')).toBe('Admin');
});
