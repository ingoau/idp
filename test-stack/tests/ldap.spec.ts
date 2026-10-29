import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ID, PASSWORD, idp, signInWithPassword } from './helpers';

const BASE = 'dc=test,dc=example';
const STACK = path.resolve(import.meta.dirname, '..');

/** Run an OpenLDAP client tool in a throwaway container on the stack network. */
function ldap(tool: string, ...args: string[]): { code: number; out: string } {
	try {
		const out = execFileSync(
			'docker',
			[
				'compose',
				'--profile',
				'tools',
				'run',
				'--rm',
				'-T',
				'ldap',
				tool,
				'-x',
				'-H',
				'ldap://idp:3890',
				...args
			],
			{ cwd: STACK, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
		);
		return { code: 0, out };
	} catch (e) {
		const err = e as { status: number; stdout: string; stderr: string };
		return { code: err.status, out: err.stdout + err.stderr };
	}
}

test('LDAP: the service account sees the people and groups its client may see', async () => {
	const shown = idp('secret', 'show', 'jellyfin');
	const dn = /bind_dn\s+(\S+)/.exec(shown)![1];
	const pw = /password\s+(\S+)/.exec(shown)![1];
	expect(dn).toBe(`uid=jellyfin,ou=service,${BASE}`);

	const people = ldap(
		'ldapsearch',
		'-D',
		dn,
		'-w',
		pw,
		'-b',
		`ou=people,${BASE}`,
		'(objectClass=person)',
		'uid',
		'mail',
		'cn',
		'memberOf',
		'entryUUID'
	);
	expect(people.code).toBe(0);
	expect(people.out).toMatch(/^dn: uid=bob,ou=people,dc=test,dc=example$/m);
	expect(people.out).toMatch(/^mail: bob@test\.example$/m);
	expect(people.out).toMatch(/^memberOf: cn=family,ou=groups,dc=test,dc=example$/m);
	expect(people.out).toMatch(/^entryUUID: [0-9a-f-]{36}$/m);
	expect(people.out).toMatch(/^uid: ada$/m);
	// eve is in no group this client can see.
	expect(people.out).not.toMatch(/uid: eve/);

	const groups = ldap(
		'ldapsearch',
		'-D',
		dn,
		'-w',
		pw,
		'-b',
		`ou=groups,${BASE}`,
		'(cn=family)',
		'member'
	);
	expect(groups.code).toBe(0);
	expect(groups.out).toMatch(/^member: uid=bob,ou=people,dc=test,dc=example$/m);

	const wrong = ldap('ldapwhoami', '-D', dn, '-w', 'not-the-password');
	expect(wrong.code).toBe(49); // invalidCredentials
});

test('LDAP: a person binds with an app password, never their account password', async ({
	page
}) => {
	await page.goto(`${ID}/signin`);
	await signInWithPassword(page, 'bob');
	await page.goto(`${ID}/security/app-password?client=jellyfin`);
	await page.waitForLoadState('networkidle');
	await page.locator('#name').fill(`ldap test ${Date.now()}`);
	await page.getByRole('button', { name: 'Make app password' }).click();
	await expect(page.getByRole('heading', { name: /Here’s your app password/ })).toBeVisible();
	const appPassword = await page.locator('span.font-mono[title]').first().getAttribute('title');
	expect(appPassword).toBeTruthy();

	const dn = `uid=bob,ou=people,${BASE}`;
	const ok = ldap('ldapwhoami', '-D', dn, '-w', appPassword!);
	expect(ok.code).toBe(0);
	expect(ok.out).toContain(dn);
	const self = ldap(
		'ldapsearch',
		'-D',
		dn,
		'-w',
		appPassword!,
		'-b',
		`ou=people,${BASE}`,
		'(uid=*)',
		'uid'
	);
	expect(self.code).toBe(0);
	expect(self.out).toMatch(/^uid: bob$/m);
	expect(self.out).not.toMatch(/^uid: ada$/m);

	expect(ldap('ldapwhoami', '-D', dn, '-w', PASSWORD).code).toBe(49);
});
