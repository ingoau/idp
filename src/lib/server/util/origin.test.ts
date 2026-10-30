import { describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { selectOrigin } from './origin.ts';
import { blockList, expandProxies, isTrusted, proxyEntryProblem } from './net.ts';
import { load } from '../config/test-helpers.ts';
import { testRt } from '../web/test-rt.ts';
import { handleRaw, INTERNAL, trustSuggestion, untrustedForward } from '../http.ts';

const ADMINS = `
groups:
  admins: { permissions: [admin] }
`;
const cfg = (server: string, extra = '') =>
	load({ 'idp.yaml': `version: 1\nserver:\n${server}\n${ADMINS}${extra}` });

describe('trusted_proxies', () => {
	it('defaults to trusting nobody', () => {
		const { config } = cfg('  url: https://id.example');
		expect(config.trustedProxies).toEqual([]);
		expect(isTrusted(blockList(config.trustedProxies), '127.0.0.1')).toBe(false);
	});
	it('expands loopback and private shorthands', () => {
		expect(expandProxies(['loopback'])).toEqual(['127.0.0.0/8', '::1/128']);
		const p = blockList(['private']);
		for (const ip of ['127.0.0.1', '::1', '10.1.2.3', '172.18.0.5', '192.168.1.9', 'fd00::1'])
			expect(isTrusted(p, ip)).toBe(true);
		for (const ip of ['8.8.8.8', '172.32.0.1', '2001:db8::1']) expect(isTrusted(p, ip)).toBe(false);
		const l = blockList(['loopback', '203.0.113.10']);
		expect(isTrusted(l, '127.0.0.5')).toBe(true);
		expect(isTrusted(l, '203.0.113.10')).toBe(true);
		expect(isTrusted(l, '10.0.0.1')).toBe(false);
	});
	it('reports invalid entries as config errors', () => {
		expect(proxyEntryProblem('172.18.0.0/16')).toBeNull();
		expect(proxyEntryProblem('fd00::/8')).toBeNull();
		expect(proxyEntryProblem('Private')).toBeNull();
		expect(proxyEntryProblem('lan')).toMatch(/isn't an IP/);
		expect(proxyEntryProblem('10.0.0.0/33')).toMatch(/prefix/);
		const { problems } = cfg('  url: https://id.example\n  trusted_proxies: [loopback, caddy]');
		expect(
			problems.some((p) => p.path === 'server.trusted_proxies' && /caddy/.test(p.message))
		).toBe(true);
	});
	it('suggests what to paste', () => {
		expect(trustSuggestion('172.18.0.5')).toMatchObject({
			entry: '172.18.0.5',
			snippet: 'server:\n  trusted_proxies: [172.18.0.5]',
			wider: { entry: '172.18.0.0/16' }
		});
		expect(trustSuggestion('192.168.1.20').wider?.entry).toBe('192.168.1.0/24');
		expect(trustSuggestion('127.0.0.1').entry).toBe('loopback');
		expect(trustSuggestion('203.0.113.7').wider).toBeUndefined();
	});
});

describe('public origin', () => {
	const { config } = cfg(
		'  url: https://id.example\n  next_url: https://login.example\n  previous_urls: [https://old.example]',
		'forward_auth:\n  domains:\n    - domain: other.example\n      host: id.other.example\n'
	);
	it('matches the Host header against configured addresses', () => {
		expect(selectOrigin(config, { host: 'login.example' }).origin).toBe('https://login.example');
		expect(selectOrigin(config, { host: 'OLD.example' }).origin).toBe('https://old.example');
		expect(selectOrigin(config, { host: 'id.other.example' }).origin).toBe(
			'https://id.other.example'
		);
		// Port added by a proxy still selects the configured address.
		expect(selectOrigin(config, { host: 'id.example:8080' }).origin).toBe('https://id.example');
	});
	it('falls back to server.url for unknown hosts', () => {
		const c = selectOrigin(config, { host: 'evil.example' });
		expect(c).toMatchObject({ origin: 'https://id.example', matched: false });
		expect(selectOrigin(config, {}).origin).toBe('https://id.example');
	});
	it('lets a trusted proxy select, never invent, a host', () => {
		expect(
			selectOrigin(config, {
				host: 'idp:8080',
				forwardedHost: 'login.example',
				forwardedProto: 'http'
			}).origin
		).toBe('https://login.example');
		expect(selectOrigin(config, { host: 'idp:8080', forwardedHost: 'evil.example' }).origin).toBe(
			'https://id.example'
		);
	});
	it('keeps any host on the dev server', () => {
		const dev = cfg('  url: http://localhost:5173').config;
		expect(selectOrigin(dev, { host: '127.0.0.1:5173' }, { lenient: true }).origin).toBe(
			'http://127.0.0.1:5173'
		);
		expect(selectOrigin(dev, { host: 'bad host/' }, { lenient: true }).origin).toBe(
			'http://localhost:5173'
		);
	});
});

function fakeReq(peer: string, headers: Record<string, string>, url = '/signin') {
	const req = {
		url,
		method: 'POST',
		headers: { ...headers },
		socket: { remoteAddress: peer }
	} as unknown as IncomingMessage;
	const res = {
		on() {},
		writeHead() {},
		end() {},
		getHeader() {}
	} as unknown as ServerResponse;
	return { req, res };
}

describe('raw layer', () => {
	const files = (proxies: string) => ({
		'idp.yaml': `version: 1\nserver:\n  url: https://id.example\n  next_url: https://login.example\n${proxies}${ADMINS}`
	});

	it('gives SvelteKit the configured origin even when the proxy isn’t trusted', async () => {
		const rt = testRt(files(''));
		// Caddy at 172.18.0.5 terminates TLS and forwards the browser's form post.
		const { req, res } = fakeReq('172.18.0.5', {
			host: 'id.example',
			origin: 'https://id.example',
			'x-forwarded-for': '198.51.100.7',
			'x-forwarded-proto': 'https',
			'x-forwarded-host': 'evil.example'
		});
		expect(await handleRaw(rt, req, res)).toBe(false);
		const h = req.headers;
		// adapter-node builds the request URL from these (server/index.js), so SvelteKit's
		// CSRF check (url.origin === Origin header) passes.
		expect(`${h[INTERNAL.proto]}://${h[INTERNAL.host]}`).toBe(h.origin);
		expect(h[INTERNAL.ip]).toBe('172.18.0.5');
		expect(h['x-forwarded-for']).toBeUndefined();
		// The spoofed host never becomes the origin; koa (oidc-provider) sees the configured one.
		expect(h['x-forwarded-host']).toBe('id.example');
		expect(h['x-forwarded-proto']).toBe('https');
		const un = untrustedForward(rt);
		expect(un).toMatchObject({ peer: '172.18.0.5', count: 1, header: 'X-Forwarded-For' });
		expect(un?.snippet).toBe('server:\n  trusted_proxies: [172.18.0.5]');
	});

	it('ignores a spoofed X-Forwarded-Host from an untrusted peer', async () => {
		const rt = testRt(files(''));
		const { req, res } = fakeReq('203.0.113.9', {
			host: 'id.example',
			'x-forwarded-host': 'login.example'
		});
		await handleRaw(rt, req, res);
		expect(req.headers[INTERNAL.host]).toBe('id.example');
		// No X-Forwarded-For/Forwarded: nothing to warn about.
		expect(untrustedForward(rt)).toBeNull();
	});

	it('lets a trusted proxy select next_url', async () => {
		const rt = testRt(files('  trusted_proxies: [172.18.0.0/16]\n'));
		const { req, res } = fakeReq('172.18.0.5', {
			host: 'idp:8080',
			'x-forwarded-for': '198.51.100.7',
			'x-forwarded-host': 'login.example',
			'x-forwarded-proto': 'https'
		});
		await handleRaw(rt, req, res);
		expect(req.headers[INTERNAL.host]).toBe('login.example');
		expect(req.headers[INTERNAL.proto]).toBe('https');
		expect(req.headers[INTERNAL.ip]).toBe('198.51.100.7');
		expect(untrustedForward(rt)).toBeNull();
	});

	it('never warns about loopback requests without forwarding headers', async () => {
		const rt = testRt(files(''));
		const { req, res } = fakeReq('127.0.0.1', { host: 'localhost:8080' });
		await handleRaw(rt, req, res);
		expect(untrustedForward(rt)).toBeNull();
		expect(req.headers[INTERNAL.host]).toBe('id.example');
	});

	it('refuses /verify from a peer that isn’t a trusted proxy, and says so (S1)', async () => {
		const rt = testRt(files(''));
		let status = 0;
		const { req } = fakeReq('203.0.113.9', {
			host: 'id.example',
			'x-original-url': 'https://app.example/admin',
			'x-forwarded-uri': '/x',
			'x-forwarded-method': 'GET'
		});
		req.url = '/verify?rd=https://app.example/';
		const res = {
			on() {},
			writeHead: (s: number) => void (status = s),
			end() {},
			getHeader() {}
		} as unknown as ServerResponse;
		expect(await handleRaw(rt, req, res)).toBe(true);
		expect(status).toBe(400);
		for (const h of ['x-original-url', 'x-forwarded-uri', 'x-forwarded-method'])
			expect(req.headers[h], h).toBeUndefined();
		expect(untrustedForward(rt)).toMatchObject({
			peer: '203.0.113.9',
			header: 'A forward-auth check (/verify)'
		});
	});

	it('drops the port from Forwarded and X-Forwarded-For entries (S20)', async () => {
		const rt = testRt(files('  trusted_proxies: [loopback]\n'));
		for (const [h, v, want] of [
			['forwarded', 'for="198.51.100.7:5678"', '198.51.100.7'],
			['forwarded', 'for="[2001:db8::1]:4711"', '2001:db8::1'],
			['x-forwarded-for', '198.51.100.8:1234', '198.51.100.8']
		]) {
			const { req, res } = fakeReq('127.0.0.1', { host: 'id.example', [h]: v });
			await handleRaw(rt, req, res);
			expect(req.headers[INTERNAL.ip], v).toBe(want);
		}
	});

	it('strips internal headers sent from outside', async () => {
		const rt = testRt(files(''));
		const { req, res } = fakeReq('203.0.113.9', {
			host: 'id.example',
			'x-idp-host': 'evil.example',
			'x-idp-proto': 'http'
		});
		await handleRaw(rt, req, res);
		expect(req.headers[INTERNAL.host]).toBe('id.example');
		expect(req.headers[INTERNAL.proto]).toBe('https');
	});
});
