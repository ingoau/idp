import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAutheliaUsers } from './authelia.ts';
import { groupKey, groupsYaml, reportCsv } from './common.ts';

const fixture = fs.readFileSync(new URL('./fixtures/authelia-users.yml', import.meta.url), 'utf8');

describe('authelia import', () => {
	const res = parseAutheliaUsers(fixture);
	const by = Object.fromEntries(res.users.map((u) => [u.username, u]));

	it('maps names, emails and groups, never passwords', () => {
		expect(by.john).toEqual({
			username: 'john',
			name: 'John Doe',
			email: 'john.doe@example.com',
			groups: ['admins', 'home-lab'],
			disabled: false
		});
		expect(by.harry.email).toBe('harry@hogwarts.example');
		expect(by.harry.groups).toEqual(['dev']);
		expect(JSON.stringify(res)).not.toContain('argon2');
	});

	it('lowercases usernames, drops bad emails and keeps disabled flags', () => {
		expect(by.bob).toMatchObject({ username: 'bob', name: 'Bob', email: null, groups: [] });
		expect(by.sleepy.disabled).toBe(true);
	});

	it('skips invalid and duplicate usernames with a reason', () => {
		expect(res.users.map((u) => u.username)).toEqual(['john', 'harry', 'bob', 'sleepy']);
		expect(res.skipped.map((s) => s.username)).toEqual(['9lives', 'bob']);
		expect(res.skipped[1].reason).toMatch(/twice/);
	});

	it('rejects files that are not Authelia user databases', () => {
		expect(() => parseAutheliaUsers('foo: bar\n')).toThrow(/users/);
	});
});

describe('import helpers', () => {
	it('turns group names into keys', () => {
		expect(groupKey('Home Lab')).toBe('home-lab');
		expect(groupKey('Équipe Café!')).toBe('equipe-cafe');
		expect(groupKey('lldap_admin')).toBe('lldap_admin');
	});

	it('writes imported groups into one file with the schema line and keeps existing entries', () => {
		const first = groupsYaml(['dev'], 'authelia', 'https://id.example');
		expect(first.split('\n')[0]).toBe(
			'# yaml-language-server: $schema=https://id.example/schema/v1.json'
		);
		expect(first).toContain('dev:\n    description: Imported from authelia');
		const second = groupsYaml(
			['dev', 'home-lab'],
			'lldap',
			'https://id.example',
			first.replace('Imported from authelia', 'Developers # mine')
		);
		expect(second).toContain('description: Developers # mine');
		expect(second).toContain('home-lab:\n    description: Imported from lldap');
	});

	it('exports CSV safely', () => {
		const csv = reportCsv([
			{
				id: '1',
				username: 'a',
				name: '=cmd, "x"',
				email: null,
				groups: ['g1', 'g2'],
				link: 'https://id/setup/x',
				expiresAt: 0,
				emailed: false
			}
		]);
		expect(csv.split('\n')[1]).toBe('a,"=cmd, ""x""",,g1 g2,https://id/setup/x,,no');
	});
});
