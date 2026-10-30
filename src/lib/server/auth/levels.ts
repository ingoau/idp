// Security levels: basic < mfa < strong. A session records which factors were used and
// when; a level is satisfied when the right factors are fresh enough.
import type { Config } from '../config/resolve.ts';
import { levelIndex } from '../config/resolve.ts';
import type { Level } from '../config/schema.ts';

export type Method =
	'passkey' | 'security_key' | 'password' | 'totp' | 'email' | 'upstream' | 'recovery' | 'link';

export interface FactorUse {
	m: Method;
	at: number;
	/** Passkey: user verified (PIN / biometrics). */
	uv?: boolean;
	/** Passkey: synced (multi-device) or device-bound. */
	synced?: boolean;
	/** Upstream key and the level it's trusted for. */
	upstream?: string;
	trust?: Level;
}

export interface LevelOptions {
	emailAsSecondFactor: boolean;
}

export function levelOptions(c: Config): LevelOptions {
	return { emailAsSecondFactor: c.auth.emailOtp.asSecondFactor && !c.auth.emailReset };
}

/** The highest level a set of factors reaches (ignoring freshness). */
export function levelOf(factors: FactorUse[], opts: LevelOptions): Level | null {
	const ms = new Set(factors.map((f) => f.m));
	// A recovery code only stands in for a lost second factor: it never signs anyone in alone.
	const first = factors.filter((f) => isFirstFactor(f.m));
	if (!first.length) return null;
	if (factors.some((f) => f.m === 'passkey' && f.uv)) return 'strong';
	const upTrust = factors.filter((f) => f.m === 'upstream').map((f) => f.trust ?? 'basic');
	const second = new Set<Method>(['totp', 'security_key', 'recovery']);
	if (opts.emailAsSecondFactor) second.add('email');
	const distinct = [...ms].filter((m) => m !== 'link');
	const has2 = distinct.length >= 2 && distinct.some((m) => second.has(m));
	// Strong: a security key plus another (non-recovery) factor, or a trusted upstream. An
	// email code only counts as that partner where email is allowed as a second factor.
	if (
		ms.has('security_key') &&
		distinct.some(
			(m) => m !== 'security_key' && m !== 'recovery' && (m !== 'email' || opts.emailAsSecondFactor)
		)
	)
		return 'strong';
	if (upTrust.includes('strong')) return 'strong';
	if (has2 || upTrust.includes('mfa')) return 'mfa';
	return 'basic';
}

/** Methods that can start a sign-in on their own (the rest only add to one). */
export function isFirstFactor(m: Method): boolean {
	return m !== 'totp' && m !== 'link' && m !== 'recovery';
}

export function maxAgeFor(c: Config, level: Level): number {
	if (level === 'strong') return c.auth.maxAgeMs.strong;
	if (level === 'mfa') return c.auth.maxAgeMs.mfa;
	return Infinity;
}

/** Whether the session's factors reach `level` with everything used within `maxAge`. */
export function satisfies(
	factors: FactorUse[],
	level: Level,
	maxAge: number,
	opts: LevelOptions,
	now = Date.now()
): boolean {
	const fresh = factors.filter((f) => now - f.at <= maxAge);
	const got = levelOf(fresh, opts);
	return !!got && levelIndex(got) >= levelIndex(level);
}

/** Highest level satisfied right now, honouring each level's own max age. */
export function currentLevel(c: Config, factors: FactorUse[], now = Date.now()): Level | null {
	const opts = levelOptions(c);
	for (const l of ['strong', 'mfa', 'basic'] as Level[])
		if (satisfies(factors, l, maxAgeFor(c, l), opts, now)) return l;
	return null;
}

export interface Requirement {
	level: Level;
	/** App-specific max age (e.g. Vaultwarden every 12h). */
	maxAge?: number;
}

export function requirementMet(
	c: Config,
	factors: FactorUse[],
	req: Requirement,
	now = Date.now()
): boolean {
	const maxAge = Math.min(maxAgeFor(c, req.level), req.maxAge ?? Infinity);
	return satisfies(factors, req.level, maxAge, levelOptions(c), now);
}

export function amrOf(factors: FactorUse[], level: Level | null): string[] {
	const out = new Set<string>();
	for (const f of factors) {
		switch (f.m) {
			case 'passkey':
				out.add(f.synced ? 'swk' : 'hwk');
				if (f.uv) out.add('user');
				break;
			case 'security_key':
				out.add('hwk');
				break;
			case 'password':
				out.add('pwd');
				break;
			case 'totp':
			case 'recovery':
				out.add('otp');
				break;
			case 'email':
				out.add('otp');
				out.add('email');
				break;
			case 'upstream':
				out.add('fed');
				break;
		}
	}
	if (level && level !== 'basic') out.add('mfa');
	return [...out];
}

// Enrolled capability ------------------------------------------------------

export interface Enrolled {
	passkeysUv: number;
	securityKeys: number;
	password: boolean;
	totp: boolean;
	email: boolean;
	upstreamTrust: Level[];
}

/** The highest level a user could reach with what they have set up. */
export function capability(e: Enrolled, opts: LevelOptions): Level | null {
	if (e.passkeysUv > 0) return 'strong';
	if (
		e.securityKeys > 0 &&
		(e.password || e.totp || (opts.emailAsSecondFactor && e.email) || e.upstreamTrust.length)
	)
		return 'strong';
	if (e.upstreamTrust.includes('strong')) return 'strong';
	const firsts =
		(e.password ? 1 : 0) + (e.email ? 1 : 0) + e.upstreamTrust.length + (e.securityKeys ? 1 : 0);
	// A security key with nothing else is one factor (basic): with any other first factor it
	// was already strong above.
	if (firsts && (e.totp || (opts.emailAsSecondFactor && e.email && firsts > 1))) return 'mfa';
	if (e.upstreamTrust.includes('mfa')) return 'mfa';
	return firsts ? 'basic' : null;
}

/** Plain words for what a level needs, used in "Needs …" lines. */
export function needsPhrase(level: Level): string {
	if (level === 'strong') return 'a passkey with a PIN or fingerprint';
	if (level === 'mfa') return 'a second step';
	return 'a sign-in';
}
