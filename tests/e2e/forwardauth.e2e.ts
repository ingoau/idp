import { test, expect } from '@playwright/test';
import { passThrough, signInWithPassword } from './helpers';

const fwd = {
	'x-forwarded-host': 'uptime.localhost',
	'x-forwarded-uri': '/dashboard',
	'x-forwarded-proto': 'http',
	'x-forwarded-method': 'GET',
	accept: 'text/html'
};

test('verify: signed out → sign-in redirect; bypass paths allowed', async ({ request }) => {
	const r = await request.get('/verify', { headers: fwd, maxRedirects: 0 });
	expect(r.status()).toBe(302);
	expect(r.headers().location).toContain('/fa/start?rd=');
	const bypass = await request.get('/verify', {
		headers: { ...fwd, 'x-forwarded-uri': '/api/status' },
		maxRedirects: 0
	});
	expect(bypass.status()).toBe(200);
	const nginx = await request.get('/verify/nginx', { headers: fwd, maxRedirects: 0 });
	expect(nginx.status()).toBe(401);
});

test('verify: signed in member gets identity headers', async ({ page, context }) => {
	await page.goto('/fa/start?rd=' + encodeURIComponent('http://uptime.localhost/dashboard'));
	let reached = false;
	page.on('request', (r) => {
		if (r.url().startsWith('http://uptime.localhost/')) reached = true;
	});
	await signInWithPassword(page, 'alex');
	await passThrough(page);
	await expect.poll(() => reached).toBe(true);
	const cookies = await context.cookies('http://localhost:5173');
	const fa = cookies.find((c) => c.name === 'idp_fa');
	expect(fa).toBeTruthy();
	const r = await page.request.get('/verify', {
		headers: { ...fwd, cookie: `idp_fa=${fa!.value}` },
		maxRedirects: 0
	});
	expect(r.status()).toBe(200);
	expect(r.headers()['remote-user']).toBe('alex');
	expect(r.headers()['remote-groups']).toContain('homelab-tinkerers');
});
