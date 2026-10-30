import { describe, expect, it } from 'vitest';
import type { ResolvedUpstream } from '../config/resolve.ts';
import {
	baseUsername,
	claim,
	claimStrings,
	isAllowed,
	mappedGroups,
	mayCreate,
	needsOrgs,
	usernameCandidates,
	type Identity
} from './rules.ts';
import { mapClaims } from './providers.ts';

const up = (extra: Partial<ResolvedUpstream> = {}): ResolvedUpstream => ({
	key: 'github',
	type: 'github',
	displayName: 'GitHub',
	trust: 'basic',
	client_id: 'x',
	...extra
});

const mia = (extra: Partial<Identity> = {}): Identity => ({
	subject: '42',
	login: 'mia-k',
	email: 'mia@school.example.edu',
	emailVerified: true,
	name: 'Mia K',
	orgs: ['Example-Org'],
	teams: ['example-org/Organisers'],
	groups: [],
	claims: {},
	...extra
});

describe('allow rules', () => {
	it('lets everyone through the gate when there are no rules, but never creates accounts', () => {
		expect(isAllowed(up(), mia())).toBe(true);
		expect(mayCreate(up({ create_accounts: true }), mia())).toBe(false);
		expect(mayCreate(up({ create_accounts: true, allow: { any: true } }), mia())).toBe(true);
	});

	it('matches orgs and teams case-insensitively', () => {
		expect(isAllowed(up({ allow: { orgs: ['example-org'] } }), mia())).toBe(true);
		expect(isAllowed(up({ allow: { orgs: ['other'] } }), mia())).toBe(false);
		expect(isAllowed(up({ allow: { teams: ['example-org/organisers'] } }), mia())).toBe(true);
		expect(isAllowed(up({ allow: { teams: ['example-org/judges'] } }), mia({ orgs: [] }))).toBe(
			false
		);
	});

	it('only counts verified emails', () => {
		const rules = up({ allow: { email_domains: ['school.example.edu'] } });
		expect(isAllowed(rules, mia())).toBe(true);
		expect(isAllowed(rules, mia({ emailVerified: false }))).toBe(false);
		expect(isAllowed(up({ allow: { email_domains: ['@SCHOOL.example.edu'] } }), mia())).toBe(true);
		expect(isAllowed(up({ allow: { emails: ['MIA@school.example.edu'] } }), mia())).toBe(true);
		expect(
			isAllowed(
				up({ allow: { emails: ['mia@school.example.edu'] } }),
				mia({ emailVerified: false })
			)
		).toBe(false);
		// No subdomain or suffix tricks.
		expect(isAllowed(rules, mia({ email: 'x@evilschool.example.edu' }))).toBe(false);
	});

	it('treats rules as alternatives', () => {
		expect(
			isAllowed(up({ allow: { orgs: ['nope'], emails: ['mia@school.example.edu'] } }), mia())
		).toBe(true);
	});

	it('knows when it needs read:org', () => {
		expect(needsOrgs(up())).toBe(false);
		expect(needsOrgs(up({ allow: { teams: ['a/b'] } }))).toBe(true);
		expect(needsOrgs(up({ group_sync: { map: [{ org: 'a', group: 'g' }] } }))).toBe(true);
		expect(needsOrgs(up({ group_sync: { map: [{ claim_value: 'a', group: 'g' }] } }))).toBe(false);
	});
});

describe('group mapping', () => {
	const sync = up({
		group_sync: {
			map: [
				{ team: 'example-org/organisers', group: 'community-organisers' },
				{ org: 'example-org', group: 'community-members' },
				{ org: 'elsewhere', group: 'elsewhere' },
				{ claim_value: 'staff', group: 'staff' }
			]
		}
	});

	it('maps teams and orgs', () => {
		expect(mappedGroups(sync, mia()).sort()).toEqual(['community-members', 'community-organisers']);
		expect(mappedGroups(sync, mia({ teams: [] }))).toEqual(['community-members']);
		expect(mappedGroups(sync, mia({ teams: [], orgs: [] }))).toEqual([]);
	});

	it('maps claim values exactly', () => {
		expect(mappedGroups(sync, mia({ orgs: [], teams: [], groups: ['staff'] }))).toEqual(['staff']);
		expect(mappedGroups(sync, mia({ orgs: [], teams: [], groups: ['Staff'] }))).toEqual([]);
	});

	it('drops groups that no longer exist', () => {
		expect(mappedGroups(sync, mia(), (g) => g !== 'community-organisers')).toEqual([
			'community-members'
		]);
	});
});

describe('claims', () => {
	it('reads nested claims and lists', () => {
		const c = { realm_access: { roles: ['a', 'b'] }, groups: 'x y', 'a.b': 1 };
		expect(claim(c, 'realm_access.roles')).toEqual(['a', 'b']);
		expect(claim(c, 'a.b')).toBe(1);
		expect(claimStrings(claim(c, 'groups'))).toEqual(['x', 'y']);
		expect(claimStrings(undefined)).toEqual([]);
	});

	it('maps OIDC claims with overrides', () => {
		const o = up({ type: 'oidc', claims: { username: 'nickname', groups: 'roles' } });
		const id = mapClaims(
			o,
			{
				sub: 's1',
				nickname: 'mk',
				email: 'm@x.org',
				email_verified: true,
				name: 'M K',
				roles: ['staff']
			},
			{
				subject: 's1',
				orgs: [],
				teams: [],
				defaults: { username: 'preferred_username', email: 'email', name: 'name' }
			}
		);
		expect(id).toMatchObject({
			subject: 's1',
			login: 'mk',
			email: 'm@x.org',
			emailVerified: true,
			name: 'M K',
			groups: ['staff']
		});
		const unverified = mapClaims(
			o,
			{ sub: 's1', email: 'm@x.org' },
			{
				subject: 's1',
				orgs: [],
				teams: [],
				defaults: { username: 'preferred_username', email: 'email', name: 'name' }
			}
		);
		expect(unverified.emailVerified).toBe(false);
	});
});

describe('usernames', () => {
	it('derives valid usernames', () => {
		expect(baseUsername('Mia-K', null)).toBe('mia-k');
		expect(baseUsername('42cool_dev', null)).toBe('cool_dev');
		expect(baseUsername(null, 'José.Núñez@x.org')).toBe('jose.nunez');
		expect(baseUsername('x', null)).toBe('userx');
		expect(baseUsername('a'.repeat(40), null)).toHaveLength(32);
		expect(baseUsername('ab--', null)).toBe('ab');
		expect(baseUsername('李', null)).toBe('user');
	});

	it('suffixes within 32 characters', () => {
		const it = usernameCandidates('a'.repeat(32));
		expect(it.next().value).toBe('a'.repeat(32));
		expect(it.next().value).toBe('a'.repeat(31) + '2');
		const short = [...usernameCandidates('mia')].slice(0, 3);
		expect(short).toEqual(['mia', 'mia2', 'mia3']);
	});
});
