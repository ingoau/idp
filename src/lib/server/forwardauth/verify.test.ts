import { describe, expect, it } from 'vitest';
import {
	canonicalPath,
	effectiveRule,
	allowedByRule,
	safeReturnTo,
	faHandoff,
	redeemFaHandoff,
	confirmFaHandoff,
	faCacheState,
	handleVerify,
	rawPathOf,
	faToken,
	FA_COOKIE
} from './verify.ts';
import { testRt, addUser } from '../web/test-rt.ts';
import { createSession, addFactors } from '../auth/sessions.ts';
import { createAppPassword } from '../auth/factors.ts';

const rt = testRt({
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  staff: {}
clients:
  vault:
    type: oidc
    redirect_uris: ['https://vault.example:8443/cb']
    allowed_groups: ['*']
forward_auth:
  - host: app.example
    allowed_groups: ['*']
    basic_auth: true
    bypass: ['/api/*', '/health']
    paths:
      - path: /admin
        allowed_groups: [admins]
        level: strong
      - path: /share
        allowed_groups: ['*']
      - path: /vault
        allowed_groups: ['*']
        level: strong
`
});
const rule = rt.config.forwardAuth.rules[0];

describe('forward-auth path matching', () => {
	it('canonicalises encoded slashes, dot segments, double slashes and ;params', () => {
		expect(canonicalPath('/api/..%2Fadmin')).toBe('/admin');
		expect(canonicalPath('/api/%2e%2e/admin')).toBe('/admin');
		expect(canonicalPath('/api/..%252Fadmin')).toBe('/admin');
		expect(canonicalPath('//admin')).toBe('/admin');
		expect(canonicalPath('/admin;jsessionid=1')).toBe('/admin');
		expect(canonicalPath('/x/..%5Cadmin')).toBe('/admin');
	});

	it('a bypass never covers a path that resolves elsewhere', () => {
		expect(effectiveRule(rule, '/api/status').bypass).toBe(true);
		expect(effectiveRule(rule, '/health').bypass).toBe(true);
		expect(effectiveRule(rule, '/health/x').bypass).toBe(false);
		for (const p of ['/api/..%2Fadmin', '/api/%2e%2e/admin', '/api/..%252Fadmin']) {
			const e = effectiveRule(rule, p);
			expect(e.bypass, p).toBe(false);
			expect(e.level, p).toBe('strong');
			expect(allowedByRule(e, ['staff']), p).toBe(false);
		}
	});

	it('stricter rules apply to every spelling (double slash, case, params)', () => {
		for (const p of ['/admin', '//admin', '/ADMIN', '/Admin/users', '/admin;x=1', '/admin/']) {
			const e = effectiveRule(rule, p);
			expect(e.level, p).toBe('strong');
			expect(allowedByRule(e, ['staff']), p).toBe(false);
			expect(allowedByRule(e, ['admins']), p).toBe(true);
		}
	});

	it('prefix rules stop at a segment boundary', () => {
		expect(effectiveRule(rule, '/administrator').level).toBe('basic');
		expect(allowedByRule(effectiveRule(rule, '/administrator'), ['staff'])).toBe(true);
		expect(effectiveRule(rule, '/share-private').groups).toEqual(['*']);
	});
});

describe('safeReturnTo', () => {
	it('never returns a protocol-relative path', () => {
		for (const rd of [
			'/.//evil.example',
			'http://localhost:5173//evil.example',
			'/\\evil.example',
			'//evil.example/x'
		]) {
			const r = safeReturnTo(rt, rd);
			if (r) expect(r.startsWith('//') || r.startsWith('/\\'), rd).toBe(false);
		}
		expect(safeReturnTo(rt, '/apps?x=1')).toBe('/apps?x=1');
		expect(safeReturnTo(rt, 'https://evil.example/')).toBeNull();
	});
});

describe('forward-auth handoff codes', () => {
	it('complete directly in the browser holding the nonce, once', () => {
		const h = faHandoff(rt, 'tok', 'https://app.example/', 'https://auth.app.example');
		expect(redeemFaHandoff(rt, h.code, { nonce: h.nonce })).toEqual({
			kind: 'done',
			token: 'tok',
			rd: 'https://app.example/'
		});
		expect(redeemFaHandoff(rt, h.code, { nonce: h.nonce }).kind).toBe('bad');
	});

	it('on another host, only after the original browser confirms (login CSRF fails)', () => {
		const h = faHandoff(rt, 'tok', 'https://app.example/', 'https://auth.app.example');
		// The victim opens the attacker's /fa/set link: no nonce, so it bounces to /fa/confirm…
		const step = redeemFaHandoff(rt, h.code, {});
		expect(step.kind).toBe('confirm');
		// …where the victim's browser doesn't hold the attacker's nonce: refused, code gone.
		expect(confirmFaHandoff(rt, h.code, 'not-the-nonce')).toBeNull();
		expect(redeemFaHandoff(rt, h.code, { n2: step.kind === 'confirm' ? step.n2 : '' }).kind).toBe(
			'bad'
		);
	});

	it('the same browser across hosts completes through /fa/confirm', () => {
		const h = faHandoff(rt, 'tok', 'https://app.example/', 'https://auth.app.example');
		const step = redeemFaHandoff(rt, h.code, {});
		if (step.kind !== 'confirm') throw new Error('expected confirm');
		expect(redeemFaHandoff(rt, h.code, { n2: step.n2 }).kind).toBe('bad'); // not confirmed yet
		const h2 = faHandoff(rt, 'tok', 'https://app.example/', 'https://auth.app.example');
		const s2 = redeemFaHandoff(rt, h2.code, {});
		if (s2.kind !== 'confirm') throw new Error('expected confirm');
		expect(confirmFaHandoff(rt, h2.code, h2.nonce)).toBe('https://auth.app.example');
		expect(redeemFaHandoff(rt, h2.code, { n2: s2.n2 }).kind).toBe('done');
	});
});

describe('forward-auth cache', () => {
	it('bumps a generation on every invalidation', () => {
		const st = faCacheState(rt);
		const g = st.gen;
		rt.bus.publish({ type: 'membership-changed', userIds: ['x'] } as never);
		expect(st.gen).toBe(g + 1);
	});
});

describe('/verify matches the raw forwarded path', () => {
	async function verify(uri: string) {
		let status = 0;
		const req = {
			url: '/verify',
			headers: {
				'x-forwarded-host': 'app.example',
				'x-forwarded-proto': 'https',
				'x-forwarded-uri': uri
			}
		};
		const res = {
			writeHead: (s: number) => void (status = s),
			end: () => {}
		};
		await handleVerify(rt, req as never, res as never, '203.0.113.1', true);
		return status;
	}

	it('`/api//../admin` is /admin (as nginx and Go see it), not a bypassed /api path', async () => {
		expect(new URL('https://x/api//../admin').pathname).toBe('/api/admin'); // why the raw path is used
		expect(rawPathOf('/api//../admin?x')).toBe('/api//../admin');
		expect(effectiveRule(rule, rawPathOf('/api//../admin')).bypass).toBe(false);
		expect(await verify('/api//../admin')).toBe(401);
		expect(await verify('/api/status')).toBe(200);
	});
});

/** Calls /verify like a trusted proxy would; returns the status and headers. */
async function call(
	headers: Record<string, string>,
	url = '/verify',
	opts: { trusted?: boolean; ip?: string } = {}
) {
	let status = 0;
	let out: Record<string, string> = {};
	const req = { url, headers };
	const res = {
		writeHead: (s: number, h?: Record<string, string>) => {
			status = s;
			out = h ?? {};
			// Node refuses header values it can't write as latin1 (ERR_INVALID_CHAR).
			for (const v of Object.values(out))
				for (const ch of String(v))
					if (ch.charCodeAt(0) > 0xff) throw new Error('ERR_INVALID_CHAR');
		},
		end: () => {}
	};
	await handleVerify(
		rt,
		req as never,
		res as never,
		opts.ip ?? '203.0.113.1',
		opts.trusted ?? true
	);
	return { status, headers: out };
}

const fwd = (uri: string, host = 'app.example') => ({
	'x-forwarded-host': host,
	'x-forwarded-proto': 'https',
	'x-forwarded-uri': uri
});

describe('/verify trusts only what it should (S1, S2)', () => {
	it('fails closed for a peer that isn’t a trusted proxy', async () => {
		expect((await call(fwd('/api/status'), '/verify', { trusted: false })).status).toBe(400);
	});

	it('never checks the `rd` parameter as the request URL', async () => {
		// Without any forwarded URL, rd pointing at a bypass path must not be allowed.
		expect((await call({}, '/verify?rd=https://app.example/api/status')).status).toBe(400);
	});

	it('nginx style uses only X-Original-URL, never a client X-Forwarded-Uri', async () => {
		// nginx passes the client's X-Forwarded-Host/-Uri to the subrequest: they must lose.
		const r = await call({
			...fwd('/api/status'),
			'x-original-url': 'https://app.example/admin'
		});
		expect(r.status).toBe(401);
		expect((await call(fwd('/api/status'), '/verify/nginx')).status).toBe(400);
		expect(
			(await call({ 'x-original-url': 'https://app.example/api/status' }, '/verify/nginx')).status
		).toBe(200);
	});
});

describe('/verify sessions', () => {
	async function signedIn(name: string, factors = [{ m: 'password' as const, at: Date.now() }]) {
		const id = await addUser(rt, { name, username: `u${Math.random().toString(36).slice(2, 8)}` });
		const { session } = await createSession(rt, id, factors, {});
		return { id, sessionId: session.id, cookie: `${FA_COOKIE}=${faToken(rt, session.id)}` };
	}

	it('sends names beyond latin1 as UTF-8 bytes instead of failing (S9)', async () => {
		for (const name of ['Łukasz Wąs', '山田太郎', 'Zoë\r\nX-Evil: 1']) {
			const u = await signedIn(name);
			const r = await call({ ...fwd('/'), cookie: u.cookie });
			expect(r.status, name).toBe(200);
			const sent = Buffer.from(r.headers['Remote-Name'], 'latin1').toString('utf8');
			expect(sent).toBe(name.replace(/[\r\n]/g, ''));
		}
	});

	it('treats a malformed cookie as signed out, not a 500 (S20)', async () => {
		const r = await call({ ...fwd('/'), cookie: `${FA_COOKIE}=%E0%A4%A` });
		expect(r.status).toBe(401);
	});

	it('a step-up is seen at once, not after the cache expires (C1)', async () => {
		const u = await signedIn('Step Up');
		expect((await call({ ...fwd('/vault'), cookie: u.cookie })).status).toBe(401);
		await addFactors(rt, u.sessionId, [{ m: 'passkey', at: Date.now(), uv: true }]);
		expect((await call({ ...fwd('/vault'), cookie: u.cookie })).status).toBe(200);
	});
});

describe('/verify basic auth with app passwords (S11, C9)', () => {
	it('lets parallel correct requests through and only counts real failures', async () => {
		const id = await addUser(rt, { username: 'webdav' });
		const { password } = await createAppPassword(rt, id, 'fa:app.example', 'dav');
		const auth = (pw: string) => ({
			...fwd('/'),
			authorization: 'Basic ' + Buffer.from(`webdav:${pw}`).toString('base64')
		});
		const results = await Promise.all(Array.from({ length: 20 }, () => call(auth(password))));
		expect(results.map((r) => r.status)).toEqual(Array(20).fill(200));
		// Someone elsewhere hammering wrong passwords…
		for (let i = 0; i < 8; i++) await call(auth('wrong-' + i), '/verify', { ip: '198.51.100.66' });
		expect((await call(auth('wrong-x'), '/verify', { ip: '198.51.100.66' })).status).toBe(429);
		// …doesn't lock the owner out from their own address.
		expect((await call(auth(password))).status).toBe(200);
		expect((await call(auth(password), '/verify', { ip: '192.0.2.10' })).status).toBe(200);
	});
});

describe('safeReturnTo compares whole origins (C13)', () => {
	it('rejects another scheme or port on an allowed host', () => {
		expect(safeReturnTo(rt, 'https://vault.example:8443/x')).toBe('https://vault.example:8443/x');
		expect(safeReturnTo(rt, 'https://vault.example/x')).toBeNull();
		expect(safeReturnTo(rt, 'https://vault.example:9999/x')).toBeNull();
		expect(safeReturnTo(rt, 'https://app.example/x')).toBe('https://app.example/x');
		expect(safeReturnTo(rt, 'https://app.example:8080/x')).toBeNull();
		// A forward-auth host on the portal's own port (one proxy, one port) is fine.
		expect(safeReturnTo(rt, 'http://app.example:5173/x')).toBe('http://app.example:5173/x');
	});
});
