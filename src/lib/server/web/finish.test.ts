import { describe, expect, it } from 'vitest';
import { isRedirect } from '@sveltejs/kit';
import { finish } from './finish.ts';
import { nextStep, stepUpInfo, requestedScopes, targetOf, type Continuation } from './flow.ts';
import { testRt, addUser } from './test-rt.ts';
import { addMember } from '../services/directory.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import type { FactorUse } from '../auth/levels.ts';
import type { Runtime } from '../runtime.ts';

const CONFIG = {
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  staff: {}
  others: {}
clients:
  secret-app:
    redirect_uris: [https://secret.example/cb]
    allowed_groups: [staff]
    level: mfa
    consent: true
  open-app:
    redirect_uris: [https://open.example/cb]
    allowed_groups: ['*']
    consent: true
  vault:
    redirect_uris: [https://vault.example/cb]
    allowed_groups: ['*']
    level: mfa
    max_age: 12h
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
			id: 's1',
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
			enrol_skipped_at: Date.now()
		}
	};
}

function interaction(
	rt: Runtime,
	key: string,
	params: Record<string, string> = {},
	iat?: number
): Continuation {
	return {
		kind: 'interaction',
		uid: 'uid1',
		details: {
			params: { client_id: key, scope: 'openid', ...params },
			iat
		} as unknown as InteractionDetails,
		client: rt.config.clients.get(key)
	};
}

async function redirectOf(p: Promise<unknown>): Promise<string> {
	try {
		await p;
	} catch (e) {
		if (isRedirect(e)) return e.location;
		throw e;
	}
	throw new Error('no redirect');
}

const meta = { ip: '203.0.113.1', userAgent: null };
const noCookies = { set() {}, get() {}, delete() {} } as never;

describe('finish() re-verifies before handing out a code', () => {
	it('POSTing ?/consent directly does not get a user outside allowed_groups (or below the level) in', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		const cont = interaction(rt, 'secret-app');
		expect((await nextStep(rt, s, [], cont)).kind).toBe('noaccess');
		expect(await redirectOf(finish(rt, s, cont, noCookies, meta, { consented: true }))).toBe(
			'/interaction/uid1'
		);
		// In the group but only basic: still back to the flow (step-up).
		await addMember(rt, u, 'staff', {
			source: 'manual',
			actor: { id: null, name: 't', via: 'cli' }
		} as never);
		expect((await nextStep(rt, s, ['staff'], cont)).kind).not.toBe('done');
		expect(await redirectOf(finish(rt, s, cont, noCookies, meta, { consented: true }))).toBe(
			'/interaction/uid1'
		);
	});
});

describe('consent covers claims asked for with the claims parameter', () => {
	it('adds the scopes behind requested claims', () => {
		expect(
			requestedScopes({
				scope: 'openid',
				claims: JSON.stringify({ userinfo: { email: null, groups: null } })
			}).sort()
		).toEqual(['email', 'groups', 'openid']);
	});

	it('shows email and groups on the consent screen when only claims ask for them', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x', email: 'a@example.com', email_verified: 1 });
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		const step = await nextStep(
			rt,
			s,
			[],
			interaction(rt, 'open-app', {
				claims: JSON.stringify({ userinfo: { email: null, groups: null } })
			})
		);
		expect(step.kind).toBe('consent');
		if (step.kind === 'consent')
			expect(step.info.claims).toEqual(expect.arrayContaining(['email', 'groups']));
	});
});

describe('step-up asks again for the first factor when it is stale', () => {
	it('password+TOTP 13h ago opening a 12h max_age app offers the password, not just TOTP', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		await rt.db
			.insertInto('totp')
			.values({ user_id: u, secret_enc: 'x', created_at: 0, last_step: 0 })
			.execute();
		const ago = Date.now() - 13 * 3600e3;
		const s = await session(rt, u, [
			{ m: 'password', at: ago },
			{ m: 'totp', at: ago }
		]);
		const t = targetOf(rt, interaction(rt, 'vault'));
		const info = await stepUpInfo(rt, s, t.requirement, false);
		expect(info.password).toBe(true);
		expect(info.first).toBe(true);
		expect(info.cannotReach).toBe(false);
		// After a fresh password, the TOTP is what's left.
		const s2 = await session(rt, u, [
			{ m: 'password', at: Date.now() },
			{ m: 'totp', at: ago }
		]);
		const info2 = await stepUpInfo(rt, s2, t.requirement, false);
		expect(info2.totp).toBe(true);
		expect(info2.first).toBe(false);
	});
});

describe('max_age=0', () => {
	it('is satisfied by any factor used since the interaction began', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		const start = Math.floor(Date.now() / 1000) - 5;
		const cont = interaction(rt, 'open-app', { max_age: '0' }, start);
		expect(targetOf(rt, cont).requirement.maxAge).toBeUndefined();
		const old = await session(rt, u, [{ m: 'password', at: start * 1000 - 60e3 }]);
		expect((await nextStep(rt, old, [], cont)).kind).toBe('stepup');
		const fresh = await session(rt, u, [{ m: 'password', at: start * 1000 + 1000 }]);
		await rt.db
			.insertInto('consents')
			.values({
				user_id: u,
				client_key: 'open-app',
				scopes: '[]',
				claims: JSON.stringify(['name', 'username']),
				granted_at: 0,
				updated_at: 0
			})
			.execute();
		expect((await nextStep(rt, fresh, [], cont)).kind).toBe('done');
	});
});

describe('enrolment grace clock', () => {
	it('starts when the requirement is raised by config alone', async () => {
		const rt = testRt(CONFIG);
		const u = await addUser(rt, { password_hash: 'x' });
		await addMember(rt, u, 'staff', {
			source: 'manual',
			actor: { id: null, name: 't', via: 'cli' }
		} as never);
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: null })
			.where('id', '=', u)
			.execute();
		const s = await session(rt, u, [{ m: 'password', at: Date.now() }]);
		await nextStep(rt, s, ['staff'], { kind: 'portal', returnTo: '/' });
		const row = await rt.db
			.selectFrom('users')
			.select('enrol_required_since')
			.where('id', '=', u)
			.executeTakeFirst();
		expect(row?.enrol_required_since).toBeTypeOf('number');
	});
});
