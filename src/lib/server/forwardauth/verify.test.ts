import { describe, expect, it } from 'vitest';
import {
	canonicalPath,
	effectiveRule,
	allowedByRule,
	safeReturnTo,
	faHandoff,
	takeFaHandoff,
	faCacheState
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
	const meta = { ip: '198.51.100.1', userAgent: 'ua' };
	it('work once, only from the same browser', () => {
		const c = faHandoff(rt, 'tok', 'https://app.example/', meta);
		expect(takeFaHandoff(rt, c, { ...meta, ip: '198.51.100.2' })).toBeNull();
		const c2 = faHandoff(rt, 'tok', 'https://app.example/', meta);
		expect(takeFaHandoff(rt, c2, meta)).toEqual({ token: 'tok', rd: 'https://app.example/' });
		expect(takeFaHandoff(rt, c2, meta)).toBeNull();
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
