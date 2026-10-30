// Regression tests for the security/correctness review fixes in the sign-in, setup and
// OIDC layers (S3–S19, C2, C16 and the double-ask in nextStep).
import { describe, expect, it } from 'vitest';
import { CompactSign } from 'jose';
import { testRt, addUser, fakeEvent } from './test-rt.ts';
import { factorChangeNeeds, soleFactor } from './setup.ts';
import {
	acrAmr,
	nextStep,
	requestedScopes,
	targetOf,
	hintedSub,
	type Continuation
} from './flow.ts';
import { allowedClaimNames } from '../oidc/grants.ts';
import { accountClaims } from '../oidc/claims.ts';
import { refreshStillGood, signingKeys } from '../oidc/provider.ts';
import {
	claimInviteUse,
	createInvite,
	emailForLinks,
	redeemInvite,
	resetMfa,
	signOutEverywhere,
	useSetupLink
} from '../services/accounts.ts';
import { addMember } from '../services/directory.ts';
import { redactPath } from '../util/text.ts';
import { wizardAccess, setWizardClaim, WIZARD_AFTER_ADMIN_MS } from './wizard.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import type { FactorUse } from '../auth/levels.ts';
import type { Runtime } from '../runtime.ts';

const CONFIG = {
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  staff: {}
attributes:
  household:
    type: string
clients:
  narrow:
    redirect_uris: [https://narrow.example/cb]
    allowed_groups: ['*']
    scopes: [profile]
    consent: true
    attributes: [household]
  vault:
    name: Vaultwarden
    redirect_uris: [https://vault.example/cb]
    allowed_groups: ['*']
    level: strong
  ha:
    name: Home Assistant
    redirect_uris: [https://ha.example/cb]
    allowed_groups: [staff]
    level: mfa
`
};

async function session(
	rt: Runtime,
	userId: string,
	factors: FactorUse[]
): Promise<SessionWithUser> {
	const user = (await rt.db
		.selectFrom('users')
		.selectAll()
		.where('id', '=', userId)
		.executeTakeFirst())!;
	return {
		user,
		factors,
		session: {
			id: `s-${userId}`,
			user_id: userId,
			created_at: 0,
			last_seen_at: Date.now(),
			expires_at: Date.now() + 1e9,
			remember: 1,
			user_agent: null,
			ip: null,
			factors: JSON.stringify(factors),
			sudo_until: null,
			revoked_at: null,
			revoked_reason: null,
			upstream: null,
			upstream_synced_at: null,
			enrol_skipped_at: null
		}
	};
}

function interaction(rt: Runtime, key: string, params: Record<string, string> = {}): Continuation {
	return {
		kind: 'interaction',
		uid: 'uid1',
		details: {
			params: { client_id: key, scope: 'openid', ...params }
		} as unknown as InteractionDetails,
		client: rt.config.clients.get(key)
	};
}

async function addPasskey(rt: Runtime, userId: string, uv = 1) {
	await rt.db
		.insertInto('passkeys')
		.values({
			id: `pk-${userId}-${Math.random()}`,
			user_id: userId,
			public_key: Buffer.alloc(1),
			counter: 0,
			transports: null,
			device_type: 'multiDevice',
			backed_up: 1,
			uv,
			aaguid: null,
			name: 'k',
			created_at: Date.now(),
			last_used_at: null,
			rp_id: 'localhost'
		} as never)
		.execute();
}

const ago = (ms: number) => Date.now() - ms;
const H = 3600e3;

describe('factor changes need a fresh sign-in (S6)', () => {
	it('a week-old mfa session may not add factors; a fresh one may', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		await rt.db
			.insertInto('totp')
			.values({ user_id: u, secret_enc: 'x', created_at: 0, last_step: 0 })
			.execute();
		const old = await session(rt, u, [
			{ m: 'password', at: ago(5 * 24 * H) },
			{ m: 'totp', at: ago(5 * 24 * H) }
		]);
		expect(await factorChangeNeeds(rt, old)).toBe('mfa');
		const fresh = await session(rt, u, [
			{ m: 'password', at: ago(60e3) },
			{ m: 'totp', at: ago(60e3) }
		]);
		expect(await factorChangeNeeds(rt, fresh)).toBeNull();
	});

	it('a link factor only counts for half an hour', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt);
		await addPasskey(rt, u);
		expect(
			await factorChangeNeeds(rt, await session(rt, u, [{ m: 'link', at: ago(60e3) }]))
		).toBeNull();
		expect(
			await factorChangeNeeds(rt, await session(rt, u, [{ m: 'link', at: ago(H) }]))
		).not.toBeNull();
	});
});

describe('setup links and invites only vouch for a brand-new account (S3)', () => {
	it('soleFactor is true only when the new factor is the only way in', async () => {
		const rt = testRt(CONFIG);
		const fresh = await addUser(rt);
		await addPasskey(rt, fresh);
		expect(await soleFactor(rt, fresh, 'passkey')).toBe(true);
		const withPassword = await addUser(rt, { password_hash: 'x' });
		await addPasskey(rt, withPassword);
		expect(await soleFactor(rt, withPassword, 'passkey')).toBe(false);
		const twoKeys = await addUser(rt);
		await addPasskey(rt, twoKeys);
		await addPasskey(rt, twoKeys);
		expect(await soleFactor(rt, twoKeys, 'passkey')).toBe(false);
	});

	it('/join/<anything>?/finish no longer adds a link factor to any session', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		await rt.db.insertInto('sessions').values(s.session).execute();
		const { actions } = await import('../../../routes/join/[token]/+page.server.ts');
		const ev = fakeEvent(rt, { locals: { session: s } });
		(ev as { params: unknown }).params = { token: 'anything' };
		await (actions.finish as (e: unknown) => Promise<unknown>)(ev);
		const row = await rt.db
			.selectFrom('sessions')
			.select('factors')
			.where('id', '=', s.session.id)
			.executeTakeFirst();
		expect(JSON.parse(row!.factors).map((f: FactorUse) => f.m)).toEqual(['password']);
	});
});

describe('invites and setup links under races (S7)', () => {
	it('a single-use invite redeemed in parallel makes one account', async () => {
		const rt = testRt(CONFIG);
		const inv = await createInvite(rt, ['staff'], { maxUses: 1 });
		const token = inv.url.split('/join/')[1];
		const results = await Promise.allSettled(
			[1, 2, 3, 4].map((i) => redeemInvite(rt, token, { username: `racer${i}`, name: `R ${i}` }))
		);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const row = await rt.db
			.selectFrom('invites')
			.select('uses')
			.where('id', '=', inv.id)
			.executeTakeFirst();
		expect(row?.uses).toBe(1);
		expect(await claimInviteUse(rt, inv.id)).toBe(false);
	});

	it('a failed redemption gives its use back', async () => {
		const rt = testRt(CONFIG);
		await addUser(rt, { username: 'taken' });
		const inv = await createInvite(rt, [], { maxUses: 1 });
		const token = inv.url.split('/join/')[1];
		await expect(redeemInvite(rt, token, { username: 'taken', name: 'T' })).rejects.toThrow();
		expect(await redeemInvite(rt, token, { username: 'free', name: 'F' })).toBeTypeOf('string');
	});

	it('a setup link is used once even when claimed in parallel', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt);
		await rt.db
			.insertInto('setup_links')
			.values({
				id: 'l1',
				token_hash: 'h',
				user_id: u,
				purpose: 'setup',
				created_by: null,
				created_at: Date.now(),
				expires_at: Date.now() + H,
				used_at: null,
				revoked_at: null
			})
			.execute();
		const r = await Promise.all([1, 2, 3].map(() => useSetupLink(rt, 'l1')));
		expect(r.filter(Boolean)).toHaveLength(1);
	});
});

describe('the claims parameter respects a client’s scopes (S4)', () => {
	it('drops claims (and consent items) whose scope the client may not have', async () => {
		const rt = testRt(CONFIG);
		const cl = rt.config.clients.get('narrow')!;
		const claims = JSON.stringify({ userinfo: { email: null, groups: null, name: null } });
		expect(requestedScopes({ scope: 'openid', claims }, cl).sort()).toEqual(['openid', 'profile']);
		expect(allowedClaimNames(['email', 'groups', 'name', 'acr'], cl)).toEqual(['name', 'acr']);
	});
});

async function grantRow(rt: Runtime, id: string, accountId: string) {
	await rt.db
		.insertInto('oidc_store')
		.values({
			id: `Grant:${id}`,
			model: 'Grant',
			payload: '{}',
			expires_at: Date.now() + 1e6,
			grant_id: null,
			user_code: null,
			uid: null,
			consumed_at: null,
			account_id: accountId,
			client_id: 'narrow'
		})
		.execute();
}

describe('refresh tokens go with the sessions (S5)', () => {
	it('sign out everywhere and an MFA reset revoke grants', async () => {
		const rt = testRt(CONFIG);
		const actor = { id: null, name: 'admin', via: 'admin-ui' as const };
		for (const fn of [signOutEverywhere, resetMfa]) {
			const u = await addUser(rt);
			await grantRow(rt, `g-${u}`, u);
			await fn(rt, u, actor);
			const left = await rt.db
				.selectFrom('oidc_store')
				.select('id')
				.where('account_id', '=', u)
				.execute();
			expect(left, fn.name).toEqual([]);
		}
	});

	it('a refresh token below the client’s level or past its max age is refused', () => {
		const rt = testRt(CONFIG);
		const vault = rt.config.clients.get('vault')!;
		const now = Date.now();
		const rtok = (acr: string, amr: string[], at = now) => ({
			kind: 'RefreshToken',
			acr,
			amr,
			authTime: Math.floor(at / 1000)
		});
		expect(refreshStillGood(vault, rtok('mfa', ['pwd', 'otp', 'mfa']))).toBe(false);
		expect(refreshStillGood(vault, rtok('strong', ['swk', 'user', 'mfa']))).toBe(true);
		expect(refreshStillGood(vault, { kind: 'AccessToken' })).toBe(true);
		expect(refreshStillGood({ ...vault, maxAgeMs: H }, rtok('strong', ['user'], now - 2 * H))).toBe(
			false
		);
	});
});

describe('attribute claims need consent (S10)', () => {
	it('an attribute the person never agreed to share stays out of userinfo', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt);
		await rt.db
			.insertInto('attribute_values')
			.values({
				user_id: u,
				attr_key: 'household',
				value: JSON.stringify('blue'),
				updated_at: 0
			} as never)
			.execute();
		const cl = rt.config.clients.get('narrow')!;
		const user = (await rt.db
			.selectFrom('users')
			.selectAll()
			.where('id', '=', u)
			.executeTakeFirst())!;
		await rt.db
			.insertInto('consents')
			.values({
				user_id: u,
				client_key: 'narrow',
				scopes: '["openid"]',
				claims: '["name"]',
				granted_at: 0,
				updated_at: 0
			})
			.execute();
		const out = await accountClaims(rt, user, cl, new Set(['openid']));
		expect(out).not.toHaveProperty('household');
		// Once agreed to, it goes out.
		await rt.db
			.updateTable('consents')
			.set({ claims: '["name","attr:household"]' })
			.where('user_id', '=', u)
			.execute();
		expect(await accountClaims(rt, user, cl, new Set(['openid']))).toHaveProperty(
			'household',
			'blue'
		);
	});
});

describe('acr requests (C2)', () => {
	it('an essential acr raises the requirement and is reported as requested', async () => {
		const rt = testRt(CONFIG);
		const claims = JSON.stringify({ id_token: { acr: { essential: true, values: ['mfa'] } } });
		const t = targetOf(rt, interaction(rt, 'narrow', { claims }));
		expect(t.requirement.level).toBe('mfa');
		const strong: FactorUse[] = [{ m: 'passkey', at: Date.now(), uv: true }];
		expect(acrAmr(rt, strong, { claims }).acr).toBe('mfa');
		expect(acrAmr(rt, strong).acr).toBe('strong');
	});

	it('an id_token_hint for someone else asks to sign in as them', async () => {
		const rt = testRt(CONFIG);
		const me = await addUser(rt, { password_hash: 'x' });
		const other = await addUser(rt);
		const [k] = await signingKeys(rt);
		const { importJWK } = await import('jose');
		const key = await importJWK(k.jwk, 'RS256');
		const hint = await new CompactSign(new TextEncoder().encode(JSON.stringify({ sub: other })))
			.setProtectedHeader({ alg: 'RS256', kid: k.jwk.kid })
			.sign(key);
		expect(await hintedSub(rt, { id_token_hint: hint })).toBe(other);
		expect(await hintedSub(rt, { id_token_hint: hint.slice(0, -4) + 'AAAA' })).toBeNull();
		const s = await session(rt, me, [{ m: 'password', at: Date.now() }]);
		const step = await nextStep(rt, s, [], interaction(rt, 'narrow', { id_token_hint: hint }));
		expect(step.kind).toBe('signin');
	});
});

describe('nextStep (C16 and asking once)', () => {
	it('clearing the grace clock clears an extension too', async () => {
		const rt = testRt();
		const u = await addUser(rt, { password_hash: 'x' });
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: 1, grace_until: Date.now() + 9e9 })
			.where('id', '=', u)
			.execute();
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		await nextStep(rt, s, [], { kind: 'portal', returnTo: '/' });
		const row = await rt.db
			.selectFrom('users')
			.select(['enrol_required_since', 'grace_until'])
			.where('id', '=', u)
			.executeTakeFirst();
		expect(row).toEqual({ enrol_required_since: null, grace_until: null });
	});

	it('an app that itself needs the missing factor goes straight to its own set-up', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		await addMember(rt, u, 'staff', { source: 'manual' });
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		// Home Assistant (mfa) for staff makes set-up due; opening Vaultwarden (strong) needs a
		// passkey this person can't have yet: one step, for Vaultwarden.
		const step = await nextStep(rt, s, ['staff'], interaction(rt, 'vault'));
		expect(step.kind).toBe('enrol');
		if (step.kind !== 'enrol') return;
		expect(step.forTarget).toBe(true);
		expect(step.state.because?.name).toBe('Vaultwarden');
		// The generic nudge, opening Home Assistant once mfa is there, names Home Assistant.
		const ha = await nextStep(rt, s, ['staff'], interaction(rt, 'ha'));
		expect(ha.kind === 'enrol' && ha.state.because?.name).toBe('Home Assistant');
	});
});

describe('small fixes', () => {
	it('redacts setup and invite tokens from logged paths (S18)', () => {
		expect(redactPath('/setup/abc123')).toBe('/setup/[token]');
		expect(redactPath('/join/xyz/more')).toBe('/join/[token]/more');
		expect(redactPath('/fa/set?c=secret&rd=x')).toBe('/fa/set?c=[redacted]&rd=x');
		expect(redactPath('/apps')).toBe('/apps');
	});

	it('emails links only to verified or admin-entered, never-used addresses (S19)', () => {
		const base = { email: 'a@example.com', created_by: 'admin', last_seen_at: null };
		expect(emailForLinks({ ...base, email_verified: 1 })).toBe('a@example.com');
		expect(emailForLinks({ ...base, email_verified: 0 })).toBe('a@example.com');
		expect(emailForLinks({ ...base, email_verified: 0, last_seen_at: 1 })).toBeNull();
		expect(emailForLinks({ ...base, email_verified: 0, created_by: null })).toBeNull();
	});

	it('the wizard closes an hour after the admin account exists (S14)', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt);
		const s = await session(rt, u, [{ m: 'passkey', at: Date.now(), uv: true }]);
		const access = async (adminAt?: number) => {
			const ev = fakeEvent(rt, { url: 'https://id.example/setup', locals: { session: s } });
			(ev.locals as { perms: { admin: boolean } }).perms = { admin: true };
			setWizardClaim(rt, ev, { t: 'x', full: false, uid: u, until: Date.now() + H, adminAt });
			return (await wizardAccess(rt, ev)).kind;
		};
		expect(await access(Date.now())).toBe('wizard');
		expect(await access(Date.now() - WIZARD_AFTER_ADMIN_MS - 1)).not.toBe('wizard');
		expect(await access(undefined)).not.toBe('wizard');
	});
});

describe('RP-initiated logout with an id_token_hint (S12)', () => {
	it('skips the question only for this session’s own account and sid', async () => {
		const rt = testRt(CONFIG);
		const { hintMatchesSession } = await import('../oidc/provider.ts');
		const { createSession, sessionCookieName } = await import('../auth/sessions.ts');
		const { importJWK } = await import('jose');
		const me = await addUser(rt);
		const other = await addUser(rt);
		const { token } = await createSession(rt, me, [{ m: 'password', at: Date.now() }], {});
		const [k] = await signingKeys(rt);
		const key = await importJWK(k.jwk, 'RS256');
		const sign = (p: object) =>
			new CompactSign(new TextEncoder().encode(JSON.stringify(p)))
				.setProtectedHeader({ alg: 'RS256' })
				.sign(key);
		const ctx = async (hint: string) =>
			({
				oidc: {
					params: { id_token_hint: hint },
					session: { accountId: me, sidFor: (c: string) => (c === 'narrow' ? 'sid-1' : undefined) }
				},
				cookies: { get: (n: string) => (n === sessionCookieName(rt) ? token : undefined) }
			}) as never;
		expect(
			await hintMatchesSession(rt, await ctx(await sign({ sub: me, aud: 'narrow', sid: 'sid-1' })))
		).toBe(true);
		// Someone else's token, or another session's sid: ask first.
		expect(await hintMatchesSession(rt, await ctx(await sign({ sub: other, aud: 'narrow' })))).toBe(
			false
		);
		expect(
			await hintMatchesSession(rt, await ctx(await sign({ sub: me, aud: 'narrow', sid: 'old' })))
		).toBe(false);
	});
});
