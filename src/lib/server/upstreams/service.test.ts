import { describe, expect, it } from 'vitest';
import type { ResolvedUpstream } from '../config/resolve.ts';
import { reconcileUpstreamMemberships, resolveAccount, syncGroups } from './service.ts';
import { mapClaims } from './providers.ts';
import { addMember } from '../services/directory.ts';
import { testRt, addUser } from '../web/test-rt.ts';
import type { Identity } from './rules.ts';

const CONFIG = {
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  staff: {}
`
};

const up = (key: string, groups: string[] = ['staff']): ResolvedUpstream =>
	({
		key,
		type: 'oidc',
		displayName: key,
		trust: 'basic',
		client_id: 'x',
		group_sync: { map: groups.map((g) => ({ claim_value: g, group: g })) }
	}) as unknown as ResolvedUpstream;

const ident = (email: string, extra: Partial<Identity> = {}): Identity => ({
	subject: email,
	login: email.split('@')[0],
	email,
	emailVerified: true,
	name: 'X',
	orgs: [],
	teams: [],
	groups: [],
	claims: {},
	...extra
});

const actor = { id: null, name: 'test', via: 'sign-in' as const };

describe('upstream sign-in never silently takes over an existing account', () => {
	it('links by email only to a verified, credential-less, non-admin account', async () => {
		const rt = testRt(CONFIG);
		const u = up('school');
		const admin = await addUser(rt, { email: 'boss@x.example', email_verified: 1 });
		await addMember(rt, admin, 'admins', { source: 'manual', actor } as never);
		expect((await resolveAccount(rt, u, ident('boss@x.example'), null, actor)).kind).toBe(
			'linkfirst'
		);
		await addUser(rt, { email: 'pw@x.example', email_verified: 1, password_hash: 'h' });
		expect((await resolveAccount(rt, u, ident('pw@x.example'), null, actor)).kind).toBe(
			'linkfirst'
		);
		await addUser(rt, { email: 'unv@x.example', email_verified: 0 });
		expect((await resolveAccount(rt, u, ident('unv@x.example'), null, actor)).kind).toBe(
			'linkfirst'
		);
		const fresh = await addUser(rt, { email: 'new@x.example', email_verified: 1 });
		const r = await resolveAccount(rt, u, ident('new@x.example'), null, actor);
		expect(r.kind === 'user' && r.user.id).toBe(fresh);
	});

	it('only trusts email_verified for the `email` claim', () => {
		const base = {
			subject: '1',
			orgs: [],
			teams: [],
			defaults: { username: 'preferred_username', email: 'email', name: 'name' }
		};
		const claims = { sub: '1', email: 'a@x.example', upn: 'b@x.example', email_verified: true };
		expect(mapClaims(up('o'), claims, base).emailVerified).toBe(true);
		const mapped = { ...up('o'), claims: { email: 'upn' } } as unknown as ResolvedUpstream;
		const id = mapClaims(mapped, claims, base);
		expect(id.email).toBe('b@x.example');
		expect(id.emailVerified).toBe(false);
	});
});

describe('upstream group sync', () => {
	it('two upstreams mapping the same group do not flap', async () => {
		const rt = testRt(CONFIG);
		const a = up('a');
		const b = up('b');
		const user = await addUser(rt);
		await syncGroups(rt, a, user, ['staff']);
		await syncGroups(rt, b, user, ['staff']);
		// a stops mapping it; b still does: the membership stays.
		expect((await syncGroups(rt, a, user, [])).removed).toEqual([]);
		const m = await rt.db
			.selectFrom('memberships')
			.selectAll()
			.where('user_id', '=', user)
			.executeTakeFirst();
		expect(m?.upstream).toBe('b');
		expect((await syncGroups(rt, b, user, [])).removed).toEqual(['staff']);
	});

	it('memberships from a removed upstream or mapping go when config changes', async () => {
		const rt = testRt(CONFIG);
		const user = await addUser(rt);
		await syncGroups(rt, up('gone'), user, ['staff']);
		(rt.config.upstreams as Map<string, ResolvedUpstream>).set('kept', up('kept', []));
		expect(await reconcileUpstreamMemberships(rt)).toBe(1);
		expect(
			await rt.db.selectFrom('memberships').selectAll().where('user_id', '=', user).execute()
		).toEqual([]);
	});
});

describe('upstream sync and the last admin', () => {
	it('never removes the last admin, and audits keeping them', async () => {
		const rt = testRt(CONFIG);
		const user = await addUser(rt);
		const a = up('a', ['admins']);
		await syncGroups(rt, a, user, ['admins']);
		expect((await syncGroups(rt, a, user, [])).removed).toEqual([]);
		const m = await rt.db
			.selectFrom('memberships')
			.selectAll()
			.where('user_id', '=', user)
			.execute();
		expect(m.map((x) => x.group_key)).toEqual(['admins']);
		const log = await rt.db
			.selectFrom('audit')
			.select('action')
			.where('action', '=', 'upstream.sync_kept_last_admin')
			.execute();
		expect(log.length).toBe(1);
		// Config dropping the upstream doesn't remove them either.
		expect(await reconcileUpstreamMemberships(rt)).toBe(0);
	});
});
