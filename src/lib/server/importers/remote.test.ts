import { describe, expect, it } from 'vitest';
import { fetchLldap } from './lldap.ts';
import { fetchAuthentik } from './authentik.ts';

function fakeFetch(routes: Record<string, (init?: RequestInit) => unknown>) {
	const calls: string[] = [];
	const f = (async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push(url);
		const key = Object.keys(routes).find((k) => url.includes(k));
		if (!key) return new Response('nope', { status: 404 });
		return Response.json(routes[key](init));
	}) as typeof fetch;
	return { f, calls };
}

describe('lldap import', () => {
	it('logs in, queries GraphQL and drops LLDAP’s own groups', async () => {
		const { f, calls } = fakeFetch({
			'/auth/simple/login': (init) => {
				expect(JSON.parse(String(init?.body))).toEqual({ username: 'admin', password: 'pw' });
				return { token: 't0k' };
			},
			'/api/graphql': (init) => {
				expect((init?.headers as Record<string, string>).authorization).toBe('Bearer t0k');
				return {
					data: {
						users: [
							{
								id: 'alice',
								email: 'alice@example.com',
								displayName: 'Alice',
								groups: [{ displayName: 'lldap_admin' }, { displayName: 'Media' }]
							},
							{ id: 'bob', email: '', displayName: '', firstName: 'Bob', lastName: 'B', groups: [] }
						]
					}
				};
			}
		});
		const res = await fetchLldap({
			url: 'http://lldap:17170/',
			user: 'admin',
			password: 'pw',
			fetch: f
		});
		expect(calls).toEqual([
			'http://lldap:17170/auth/simple/login',
			'http://lldap:17170/api/graphql'
		]);
		expect(res.users).toEqual([
			{
				username: 'alice',
				name: 'Alice',
				email: 'alice@example.com',
				groups: ['media'],
				disabled: undefined
			},
			{ username: 'bob', name: 'Bob B', email: null, groups: [], disabled: undefined }
		]);
	});
});

describe('authentik import', () => {
	it('pages through users, resolves groups and skips service accounts', async () => {
		const { f } = fakeFetch({
			'/core/groups/': () => ({
				pagination: { next: 0 },
				results: [
					{ pk: 'g1', name: 'authentik Admins' },
					{ pk: 'g2', name: 'Family' }
				]
			}),
			'/core/users/?page=1': () => ({
				pagination: { next: 2 },
				results: [
					{
						pk: 1,
						username: 'akadmin',
						name: 'Admin',
						email: 'a@x.example',
						is_active: true,
						type: 'internal',
						groups: ['g1']
					}
				]
			}),
			'/core/users/?page=2': () => ({
				pagination: { next: 0 },
				results: [
					{ pk: 2, username: 'ak-outpost-abc', type: 'internal_service_account', groups: [] },
					{
						pk: 3,
						username: 'Sam',
						name: 'Sam',
						email: 'sam@x.example',
						is_active: false,
						groups_obj: [{ pk: 'g2', name: 'Family' }]
					}
				]
			})
		});
		const res = await fetchAuthentik({ url: 'https://auth.example/api/v3', token: 't', fetch: f });
		expect(res.users.map((u) => [u.username, u.groups, u.disabled])).toEqual([
			['akadmin', ['authentik-admins'], false],
			['sam', ['family'], true]
		]);
		expect(res.skipped).toEqual([{ username: 'ak-outpost-abc', reason: 'service account' }]);
	});
});
