import { describe, expect, it } from 'vitest';
import {
	capability,
	currentLevel,
	levelOf,
	requirementMet,
	satisfies,
	type Enrolled,
	type FactorUse
} from './levels.ts';
import { load } from '../config/test-helpers.ts';

const opts = { emailAsSecondFactor: false };
const now = 1_000_000_000_000;
const f = (m: FactorUse['m'], ago = 0, extra: Partial<FactorUse> = {}): FactorUse => ({
	m,
	at: now - ago,
	...extra
});

describe('levelOf', () => {
	it('needs a first factor', () => {
		expect(levelOf([], opts)).toBeNull();
		expect(levelOf([f('totp')], opts)).toBeNull();
		expect(levelOf([f('link')], opts)).toBeNull();
	});

	it('password alone is basic; with TOTP it is mfa', () => {
		expect(levelOf([f('password')], opts)).toBe('basic');
		expect(levelOf([f('password'), f('totp')], opts)).toBe('mfa');
		expect(levelOf([f('password'), f('recovery')], opts)).toBe('mfa');
	});

	it('a user-verified passkey is strong; without UV it is basic', () => {
		expect(levelOf([f('passkey', 0, { uv: true })], opts)).toBe('strong');
		expect(levelOf([f('passkey', 0, { uv: false })], opts)).toBe('basic');
	});

	it('a security key plus another factor is strong, but not with only a recovery code', () => {
		expect(levelOf([f('security_key'), f('password')], opts)).toBe('strong');
		expect(levelOf([f('security_key'), f('recovery')], opts)).toBe('mfa');
		// S20: an email code partners a security key only where email is a second factor.
		expect(levelOf([f('security_key'), f('email')], opts)).toBe('mfa');
		expect(levelOf([f('security_key'), f('email')], { emailAsSecondFactor: true })).toBe('strong');
	});

	it('email counts as a second factor only when configured', () => {
		expect(levelOf([f('password'), f('email')], opts)).toBe('basic');
		expect(levelOf([f('password'), f('email')], { emailAsSecondFactor: true })).toBe('mfa');
	});

	it('upstream sign-ins reach the level they are trusted for', () => {
		expect(levelOf([f('upstream', 0, { trust: 'mfa' })], opts)).toBe('mfa');
		expect(levelOf([f('upstream', 0, { trust: 'strong' })], opts)).toBe('strong');
		expect(levelOf([f('upstream')], opts)).toBe('basic');
	});
});

describe('satisfies (freshness)', () => {
	const pk = [f('passkey', 20 * 60e3, { uv: true })];
	it('honours max age', () => {
		expect(satisfies(pk, 'strong', 15 * 60e3, opts, now)).toBe(false);
		expect(satisfies(pk, 'strong', 30 * 60e3, opts, now)).toBe(true);
		expect(satisfies(pk, 'basic', Infinity, opts, now)).toBe(true);
	});

	it('only counts factors that are fresh together', () => {
		const mixed = [f('password', 10 * 86400e3), f('totp', 60e3)];
		expect(satisfies(mixed, 'mfa', 7 * 86400e3, opts, now)).toBe(false);
		expect(satisfies(mixed, 'basic', Infinity, opts, now)).toBe(true);
	});

	it('uses each level’s configured max age for the current level', () => {
		const { config } = load({ 'a.yaml': 'version: 1\n' });
		expect(currentLevel(config, pk, now)).toBe('mfa');
		expect(currentLevel(config, [f('passkey', 60e3, { uv: true })], now)).toBe('strong');
		expect(
			requirementMet(
				config,
				[f('passkey', 60e3, { uv: true })],
				{ level: 'strong', maxAge: 30e3 },
				now
			)
		).toBe(false);
	});
});

describe('capability', () => {
	const none: Enrolled = {
		passkeysUv: 0,
		securityKeys: 0,
		password: false,
		totp: false,
		email: false,
		upstreamTrust: []
	};
	it('is what someone could reach with what they set up', () => {
		expect(capability(none, opts)).toBeNull();
		expect(capability({ ...none, password: true }, opts)).toBe('basic');
		expect(capability({ ...none, password: true, totp: true }, opts)).toBe('mfa');
		expect(capability({ ...none, passkeysUv: 1 }, opts)).toBe('strong');
		expect(capability({ ...none, securityKeys: 1, password: true }, opts)).toBe('strong');
		expect(capability({ ...none, password: true, email: true }, opts)).toBe('basic');
		expect(
			capability({ ...none, password: true, email: true }, { emailAsSecondFactor: true })
		).toBe('mfa');
		expect(capability({ ...none, upstreamTrust: ['mfa'] }, opts)).toBe('mfa');
	});
});

describe('recovery codes and security keys', () => {
	it('a recovery code only replaces a second factor, never the first', () => {
		expect(levelOf([f('recovery')], opts)).toBeNull();
		expect(levelOf([f('recovery'), f('totp')], opts)).toBeNull();
		expect(levelOf([f('password'), f('recovery')], opts)).toBe('mfa');
	});

	it('a security key alone is basic, and capability agrees with levelOf', () => {
		const none: Enrolled = {
			passkeysUv: 0,
			securityKeys: 0,
			password: false,
			totp: false,
			email: false,
			upstreamTrust: []
		};
		expect(levelOf([f('security_key')], opts)).toBe('basic');
		expect(capability({ ...none, securityKeys: 1 }, opts)).toBe('basic');
		expect(capability({ ...none, securityKeys: 2 }, opts)).toBe('basic');
		expect(capability({ ...none, securityKeys: 1, totp: true }, opts)).toBe('strong');
		expect(levelOf([f('security_key'), f('totp')], opts)).toBe('strong');
	});
});
