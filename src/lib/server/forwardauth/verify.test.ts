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
	rawPathOf
} from './verify.ts';
import { testRt } from '../web/test-rt.ts';

const rt = testRt({
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  staff: {}
forward_auth:
  - host: app.example
    allowed_groups: ['*']
    bypass: ['/api/*', '/health']
    paths:
      - path: /admin
        allowed_groups: [admins]
        level: strong
      - path: /share
        allowed_groups: ['*']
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
		await handleVerify(rt, req as never, res as never, '203.0.113.1');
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
