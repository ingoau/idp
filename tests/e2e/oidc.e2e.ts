import { test, expect } from '@playwright/test';
import { idp, passThrough, signInWithPassword } from './helpers';

const REDIRECT = 'http://photos.localhost:5174/auth/login';

test('authorization code flow: sign in, consent, tokens, userinfo', async ({ page, request }) => {
	const secret = /client_secret\s+(\S+)/.exec(idp('secret', 'show', 'immich'))![1];
	const verifier = 'v'.repeat(50);
	const challenge = Buffer.from(
		await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
	).toString('base64url');
	const auth = `/oidc/auth?client_id=immich&response_type=code&scope=openid%20profile%20email%20groups&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s1&nonce=n1&code_challenge=${challenge}&code_challenge_method=S256`;

	let code: string | null = null;
	// The app isn't running; catch the browser heading to its callback.
	page.on('request', (r) => {
		if (r.url().startsWith(REDIRECT)) code = new URL(r.url()).searchParams.get('code');
	});
	await page.goto(auth);
	await expect(page.getByText('Signing in to')).toBeVisible();
	await signInWithPassword(page, 'sam');
	await passThrough(page);
	await expect.poll(() => code, { timeout: 10_000 }).not.toBeNull();

	const tok = await request.post('/oidc/token', {
		form: {
			grant_type: 'authorization_code',
			code: code!,
			redirect_uri: REDIRECT,
			code_verifier: verifier
		},
		headers: { authorization: 'Basic ' + Buffer.from(`immich:${secret}`).toString('base64') }
	});
	expect(tok.ok()).toBeTruthy();
	const tokens = await tok.json();
	const idToken = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());
	expect(idToken.acr).toBe('basic');
	expect(idToken.amr).toContain('pwd');

	const me = await (
		await request.get('/oidc/me', { headers: { authorization: `Bearer ${tokens.access_token}` } })
	).json();
	expect(me.preferred_username).toBe('sam');
	expect(me.groups).toContain('family');
	expect(me.quota).toBe(50);
});

test('an app that needs mfa asks a password-only session for one more step', async ({ page }) => {
	await page.goto('/signin');
	await signInWithPassword(page, 'alex');
	await page.goto(
		'/oidc/auth?client_id=home-assistant&response_type=code&scope=openid&redirect_uri=' +
			encodeURIComponent('http://ha.localhost:5174/auth/oidc/callback') +
			'&state=x&nonce=y&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256'
	);
	await expect(page.getByRole('heading', { name: /One more step|Quick one first/ })).toBeVisible();
});

test('no access to an app outside your groups', async ({ page }) => {
	await page.goto('/signin');
	await signInWithPassword(page, 'priya');
	await page.goto(
		'/oidc/auth?client_id=grafana&response_type=code&scope=openid&redirect_uri=' +
			encodeURIComponent('http://grafana.localhost:5174/login/generic_oauth') +
			'&state=x&nonce=y&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256'
	);
	await expect(page.getByRole('heading', { name: 'Not this one' })).toBeVisible();
});

test('redirect mismatch shows a reference code', async ({ page }) => {
	await page.goto(
		'/oidc/auth?client_id=immich&response_type=code&scope=openid&redirect_uri=' +
			encodeURIComponent('http://photos.localhost:5174/evil') +
			'&state=x&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256'
	);
	await expect(page).toHaveURL(/\/error\/redirect\?ref=/);
	await expect(page.getByText(/[0-9A-F]{4}-[0-9A-F]{4}/).first()).toBeVisible();
});
