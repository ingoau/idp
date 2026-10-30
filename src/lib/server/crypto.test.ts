import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
	appPassword,
	decrypt,
	deriveClientSecret,
	encrypt,
	linkToken,
	loadKeys,
	numericCode,
	recoveryCode,
	refCode,
	safeEqual,
	signToken,
	verifyToken
} from './crypto.ts';

const MASTER = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const keys = loadKeys('/nonexistent', { IDP_MASTER_KEY: MASTER });

describe('master key', () => {
	it('prefers IDP_MASTER_KEY_FILE, then IDP_MASTER_KEY, else creates data/master.key', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-keys-'));
		onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
		const file = path.join(dir, 'k');
		fs.writeFileSync(file, MASTER + '\n');
		expect(loadKeys(dir, { IDP_MASTER_KEY_FILE: file, IDP_MASTER_KEY: 'ignored' }).origin).toBe(
			'file-env'
		);
		expect(keys.origin).toBe('env');
		const gen = loadKeys(dir, {});
		expect(gen.origin).toBe('generated');
		expect(fs.statSync(path.join(dir, 'master.key')).mode & 0o777).toBe(0o600);
		const again = loadKeys(dir, {});
		expect(again.origin).toBe('data');
		expect(again.master.equals(gen.master)).toBe(true);
	});

	it('rejects short keys', () => {
		expect(() => loadKeys('/x', { IDP_MASTER_KEY: 'abcd' })).toThrow(/32 bytes/);
	});
});

describe('derived client secrets', () => {
	it('are stable for the same key, client and generation', () => {
		const a = deriveClientSecret(keys, 'immich', 1);
		expect(a).toBe(deriveClientSecret(loadKeys('/x', { IDP_MASTER_KEY: MASTER }), 'immich', 1));
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		// Pinned so a refactor can't silently change every client's secret.
		expect(a).toBe('N_WcjVpI2AmWl1kD3Ocz9cHkct-Bi731z4uTiI5HJJA');
	});

	it('change with the generation, the client and the master key', () => {
		const a = deriveClientSecret(keys, 'immich', 1);
		expect(deriveClientSecret(keys, 'immich', 2)).not.toBe(a);
		expect(deriveClientSecret(keys, 'jellyfin', 1)).not.toBe(a);
		expect(
			deriveClientSecret(
				loadKeys('/x', { IDP_MASTER_KEY: MASTER.replace(/^00/, '01') }),
				'immich',
				1
			)
		).not.toBe(a);
	});

	it('optionally carry the idp_ prefix', () => {
		expect(deriveClientSecret(keys, 'immich', 1, true)).toBe(
			'idp_' + deriveClientSecret(keys, 'immich', 1)
		);
	});
});

describe('encryption', () => {
	it('round-trips and uses a fresh IV each time', () => {
		const a = encrypt(keys, 'JBSWY3DPEHPK3PXP');
		const b = encrypt(keys, 'JBSWY3DPEHPK3PXP');
		expect(a).not.toBe(b);
		expect(a.startsWith('v1.')).toBe(true);
		expect(decrypt(keys, a)).toBe('JBSWY3DPEHPK3PXP');
	});

	it('detects tampering and the wrong key', () => {
		const box = encrypt(keys, 'secret');
		const [v, iv, ct, tag] = box.split('.');
		const flipped = Buffer.from(ct, 'base64url');
		flipped[0] ^= 1;
		expect(() => decrypt(keys, [v, iv, flipped.toString('base64url'), tag].join('.'))).toThrow();
		expect(() =>
			decrypt(loadKeys('/x', { IDP_MASTER_KEY: MASTER.replace(/ff$/, 'fe') }), box)
		).toThrow();
		expect(() => decrypt(keys, 'v2.a.b.c')).toThrow(/version/);
	});
});

describe('tokens', () => {
	it('signs and verifies short-lived tokens', () => {
		const t = signToken(keys, 'test', { u: 'x' }, 60e3);
		expect(verifyToken<{ u: string }>(keys, 'test', t)?.u).toBe('x');
		expect(verifyToken(keys, 'test', t.slice(0, -2) + 'AA')).toBeNull();
		expect(verifyToken(keys, 'test', signToken(keys, 'test', { u: 'x' }, -1))).toBeNull();
		expect(verifyToken(keys, 'test', 'garbage')).toBeNull();
	});

	it('never accepts a token of one type as another (login cookie replayed as setup)', () => {
		const login = signToken(keys, 'login', { login: 'ingo', userId: 'u1' }, 60e3);
		expect(verifyToken(keys, 'login', login)).not.toBeNull();
		expect(verifyToken(keys, 'setup', login)).toBeNull();
		expect(verifyToken(keys, 'fa', login)).toBeNull();
		// A payload can't smuggle its own type in.
		const sneaky = signToken(keys, 'login', { typ: 'setup', userId: 'u1' } as object, 60e3);
		expect(verifyToken(keys, 'setup', sneaky)).toBeNull();
		expect(verifyToken<{ typ: string }>(keys, 'login', sneaky)?.typ).toBe('login');
	});

	it('generates readable codes in the documented shapes', () => {
		expect(linkToken()).toMatch(/^([A-Za-z0-9]{4}-){3}[A-Za-z0-9]{4}$/);
		expect(recoveryCode()).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
		expect(appPassword()).toMatch(/^([a-z0-9]{4}-){3}[a-z0-9]{4}$/);
		expect(refCode()).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
		expect(numericCode()).toMatch(/^\d{6}$/);
		expect(new Set(Array.from({ length: 50 }, linkToken)).size).toBe(50);
	});

	it('compares in constant time without throwing on length mismatch', () => {
		expect(safeEqual('abc', 'abc')).toBe(true);
		expect(safeEqual('abc', 'abd')).toBe(false);
		expect(safeEqual('abc', 'abcd')).toBe(false);
	});
});
