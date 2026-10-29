import { test, expect, type APIRequestContext } from '@playwright/test';

const ORIGIN = 'http://localhost:5173';

async function step2(request: APIRequestContext, login: string) {
	const res = await request.post('/signin?/continue', {
		form: { login },
		headers: { origin: ORIGIN, 'x-sveltekit-action': 'true' },
		maxRedirects: 0
	});
	expect(res.status()).toBeLessThan(500);
	const data = await (await request.get('/signin/__data.json')).text();
	const cookie =
		(await request.storageState()).cookies.find((c) => c.name === 'idp_login')?.value ?? '';
	return { data, cookie };
}

test('step 2 of sign-in shows nothing about the account (no name, email, methods or user id)', async ({
	playwright
}) => {
	const a = await playwright.request.newContext({ baseURL: ORIGIN });
	const b = await playwright.request.newContext({ baseURL: ORIGIN });
	const known = await step2(a, 'sam');
	const unknown = await step2(b, 'nobody-here-xyz');
	expect(known.data).not.toContain('Sam Miller');
	expect(known.data).not.toMatch(/s\*+@|example\.com/);
	// Same shape apart from the typed login.
	expect(known.data.replaceAll('sam', 'X')).toBe(unknown.data.replaceAll('nobody-here-xyz', 'X'));
	// The pending-login cookie carries only the login.
	const body = JSON.parse(Buffer.from(known.cookie.split('.')[0], 'base64url').toString());
	expect(Object.keys(body).sort()).toEqual(['exp', 'login', 'typ']);
	await a.dispose();
	await b.dispose();
});

test('the idp_login cookie replayed as idp_setup cannot register a passkey', async ({
	playwright
}) => {
	const ctx = await playwright.request.newContext({ baseURL: ORIGIN });
	const { cookie } = await step2(ctx, 'ingo');
	const res = await ctx.post('/api/webauthn', {
		data: { action: 'register-options' },
		headers: { cookie: `idp_setup=${cookie}`, origin: ORIGIN }
	});
	expect(res.status()).toBe(401);
	await ctx.dispose();
});

test('passkey APIs only take same-origin JSON', async ({ request }) => {
	const plain = await request.post('/api/webauthn', {
		data: JSON.stringify({ action: 'register-options' }),
		headers: { 'content-type': 'text/plain', origin: ORIGIN }
	});
	expect(plain.status()).toBe(415);
	const cross = await request.post('/api/passkeys', {
		data: { action: 'rename', id: 'x', name: 'y' },
		headers: { origin: 'https://evil.example' }
	});
	expect(cross.status()).toBe(403);
});

test('/fa/set no longer accepts a token in the URL', async ({ request }) => {
	const res = await request.get('/fa/set?t=anything&rd=http%3A%2F%2Flocalhost%3A5173%2F', {
		maxRedirects: 0
	});
	expect(res.status()).toBe(400);
});

test('return_to never becomes a protocol-relative redirect', async ({ request }) => {
	for (const rt of ['/.//evil.example', 'http://localhost:5173//evil.example']) {
		const res = await request.get(`/signin?return_to=${encodeURIComponent(rt)}`, {
			maxRedirects: 0
		});
		const loc = res.headers()['location'] ?? '';
		expect(loc.startsWith('//')).toBe(false);
		expect(await res.text()).not.toContain('"//evil.example');
	}
});
