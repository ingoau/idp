import { test, expect } from '@playwright/test';
import { app, http, poll, signInWithPassword, signOut } from './helpers';

const BCL = app('bcl');
type Events = {
	logins: { sub: string; sid: string; username: string }[];
	logouts: { sub: string; sid: string; typ: string; problems: string[] }[];
};
const events = async () => (await http(`${BCL}/events`)).json() as Events;

test('signing out of idp sends a back-channel logout token to the app', async ({ page }) => {
	await page.goto(`${BCL}/login`);
	await signInWithPassword(page, 'lee');
	await expect(page.getByRole('heading', { name: 'Signed in as lee' })).toBeVisible();
	const sid = await page.locator('#sid').innerText();
	const login = (await events()).logins.find((l) => l.sid === sid)!;
	expect(login.username).toBe('lee');

	await signOut(page);
	const logout = await poll(
		async () => (await events()).logouts.find((l) => l.sid === sid),
		'logout token'
	);
	expect(logout.sub).toBe(login.sub);
	expect(logout.problems).toEqual([]);
	expect(logout.typ).toBe('logout+jwt');
});
