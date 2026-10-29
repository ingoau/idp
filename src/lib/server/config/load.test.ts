import { describe, expect, it } from 'vitest';
import { ADMINS, load, tmpConfig } from './test-helpers.ts';
import { loadRaw } from './load.ts';
import type { MigrationStep } from './migrate.ts';

const errors = <T extends { severity: string }>(ps: T[]) =>
	ps.filter((p) => p.severity === 'error');

describe('config loader', () => {
	it('merges maps across files and records where each item lives', () => {
		const { config, problems } = load({
			'groups.yaml': ADMINS,
			'clients/a.yaml': `
version: 1
clients:
  immich:
    redirect_uris: [https://photos.example/cb]
    allowed_groups: [admins]
`
		});
		expect(errors(problems)).toEqual([]);
		expect(config.clients.get('immich')?.redirectUris).toEqual(['https://photos.example/cb']);
		expect(config.sources.get('clients.immich')).toEqual({ file: 'clients/a.yaml', line: 3 });
	});

	it('reports a key defined in two files with both files and lines', () => {
		const { problems } = load({
			'a.yaml': ADMINS,
			'b.yaml': `
version: 1
# a comment
groups:
  admins:
    permissions: [admin]
`
		});
		const dup = errors(problems).find((p) => p.message.includes('defined twice'));
		expect(dup).toMatchObject({
			file: 'b.yaml',
			line: 4,
			message: 'groups.admins is defined twice: a.yaml:3 and b.yaml:4'
		});
	});

	it('suggests the closest allowed value', () => {
		const { problems } = load({
			'a.yaml': `
version: 1
groups:
  admins:
    permissions: [admin]
clients:
  wiki:
    redirect_uris: [https://wiki.example/cb]
    allowed_groups: [admins]
    level: strnog
`
		});
		const p = errors(problems)[0];
		expect(p).toMatchObject({ file: 'a.yaml', line: 9, hint: 'Did you mean strong?' });
	});

	it('suggests group names for unknown groups', () => {
		const { problems } = load({
			'a.yaml': `
version: 1
groups:
  admins:
    permissions: [admin]
  family: {}
clients:
  wiki:
    redirect_uris: [https://wiki.example/cb]
    allowed_groups: [famliy]
`
		});
		expect(errors(problems)[0]).toMatchObject({
			message: 'Unknown group "famliy"',
			hint: 'Did you mean family?',
			file: 'a.yaml',
			line: 7
		});
	});

	it('reports YAML syntax errors and unknown keys with lines', () => {
		const { problems } = load({
			'a.yaml': 'version: 1\nserver:\n  url: [\n',
			'b.yaml': 'version: 1\nsevrer:\n  url: https://x.example\n'
		});
		expect(problems.find((p) => p.file === 'a.yaml')?.severity).toBe('error');
		expect(problems.find((p) => p.file === 'b.yaml')).toMatchObject({
			message: 'Unknown key: sevrer',
			line: 1
		});
	});

	it('requires version: 1', () => {
		const { problems } = load({ 'a.yaml': 'version: 2\n' });
		expect(errors(problems)[0]).toMatchObject({ path: 'version', line: 1, file: 'a.yaml' });
	});

	it('says how to fix a missing version', () => {
		const { problems } = load({ 'a.yaml': 'groups:\n  admins:\n    permissions: [admin]\n' });
		expect(errors(problems)[0].message).toBe('Every file starts with `version: 1`');
		expect(errors(load({ 'a.yaml': 'version: 2\n' }).problems)[0].message).toMatch(/newer/);
	});

	it('migrates older versions in memory with a warning', () => {
		const dir = tmpConfig({ 'a.yaml': 'version: 0\nserver:\n  url: https://id.example\n' });
		const step: MigrationStep = { from: 0, describe: 'noop', run() {} };
		const raw = loadRaw(dir, undefined, { current: 1, steps: [step] });
		expect(raw.problems).toEqual([
			expect.objectContaining({
				severity: 'warning',
				message: expect.stringMatching(/version 0; read as version 1/)
			})
		]);
		expect(raw.merged.server?.url).toBe('https://id.example');
		// Without a step it's an error.
		expect(loadRaw(dir).problems[0].severity).toBe('error');
	});

	it('rejects a forward_auth domain listed in two files', () => {
		const fa = 'version: 1\nforward_auth:\n  domains:\n    - domain: home.example\n  rules: []\n';
		const { problems } = load({ 'a.yaml': fa, 'b.yaml': fa });
		expect(errors(problems)[0].message).toMatch(/home.example is listed twice/);
	});
});

describe('config resolver', () => {
	it('adds an implicit admins group when no groups are declared', () => {
		const { config, problems } = load({ 'a.yaml': 'version: 1\n' });
		expect(errors(problems)).toEqual([]);
		expect(config.groups.get('admins')).toMatchObject({ isAdmin: true, hidden: true });
	});

	it('errors when declared groups leave nobody admin', () => {
		const { problems } = load({ 'a.yaml': 'version: 1\ngroups:\n  family: {}\n' });
		expect(errors(problems).map((p) => p.message)).toContain(
			'No group has the admin permission, so nobody could run idp'
		);
	});

	it('rejects groups that grant each other in a loop', () => {
		const { problems } = load({
			'a.yaml': `
version: 1
groups:
  admins:
    permissions: [admin]
  a:
    permissions: [{ manage_members: [b] }]
  b:
    permissions: [{ invite: [a] }]
  c:
    permissions: [{ manage_members: [c] }]
`
		});
		const loops = errors(problems).filter((p) => p.message.includes('loop'));
		expect(loops).toHaveLength(1);
		expect(loops[0].message).toBe('Groups grant each other in a loop: a → b → a');
	});

	it('warns when a group can reach admin', () => {
		const { problems } = load({
			'a.yaml': `
version: 1
groups:
  admins:
    permissions: [admin]
  helpers:
    permissions: [{ manage_members: [admins] }]
`
		});
		expect(
			problems.find((p) => p.severity === 'warning' && p.path === 'groups.helpers')?.message
		).toMatch(/make people admins/);
	});

	it('rejects a hidden group that is requestable', () => {
		const { problems } = load({
			'a.yaml': `
version: 1
groups:
  admins:
    permissions: [admin]
  secret:
    hidden: true
    requestable_by: ["*"]
`
		});
		expect(errors(problems)[0]).toMatchObject({ path: 'groups.secret', line: 5 });
		expect(errors(problems)[0].message).toMatch(/hidden and requestable/);
	});

	it('defaults the URL and RP ID from the dev URL', () => {
		const { config } = load({ 'a.yaml': 'version: 1\n' });
		expect(config.url).toBe('http://localhost:5173');
		expect(config.rpId).toBe('localhost');
	});
});
