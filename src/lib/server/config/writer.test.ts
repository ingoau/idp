import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { load } from './test-helpers.ts';
import {
	addItemEdit,
	addRedirectUriEdit,
	checkWrites,
	commitWrites,
	ConfigWriteError,
	setValueEdit
} from './writer.ts';
import { loadRaw } from './load.ts';

const CLIENTS = `# yaml-language-server: $schema=../schema/v1.json
version: 1
# Media apps
clients:
  immich: # photos
    url: https://photos.example
    # where Immich sends people back
    redirect_uris:
      - https://photos.example/auth/login # web
      - app.immich:///oauth-callback
    allowed_groups: [admins]
  jellyfin:
    redirect_uris: [https://tv.example/cb]
    allowed_groups: [admins]
`;
const GROUPS = 'version: 1\ngroups:\n  admins:\n    permissions: [admin]\n';

describe('config writer', () => {
	it('adds a redirect URI to the defining file, keeping comments', () => {
		const { config, dir } = load({ 'clients/media.yaml': CLIENTS, 'groups.yaml': GROUPS });
		const w = addRedirectUriEdit(config, 'immich', 'https://photos.example/auth/callback');
		expect(w.rel).toBe('clients/media.yaml');
		for (const c of [
			'# yaml-language-server',
			'# Media apps',
			'# photos',
			'# where Immich sends people back',
			'# web'
		])
			expect(w.after).toContain(c);
		expect(w.after).toContain('      - https://photos.example/auth/callback\n');
		checkWrites(config, [w]);
		commitWrites([w]);
		const raw = loadRaw(dir);
		expect(raw.problems).toEqual([]);
		expect(
			(raw.merged.clients as Record<string, { redirect_uris: string[] }>).immich.redirect_uris
		).toEqual([
			'https://photos.example/auth/login',
			'app.immich:///oauth-callback',
			'https://photos.example/auth/callback'
		]);
		expect(fs.readdirSync(path.join(dir, 'clients'))).toEqual(['media.yaml']);
	});

	it('adds to a flow sequence and is idempotent', () => {
		const { config } = load({ 'clients/media.yaml': CLIENTS, 'groups.yaml': GROUPS });
		const w = addRedirectUriEdit(config, 'jellyfin', 'https://tv.example/cb2');
		expect(w.after).toMatch(
			/redirect_uris: \[ ?https:\/\/tv\.example\/cb, https:\/\/tv\.example\/cb2 ?\]/
		);
		const again = addRedirectUriEdit(config, 'jellyfin', 'https://tv.example/cb');
		expect(again.after.match(/tv\.example\/cb\b/g)).toHaveLength(1);
	});

	it('puts new items into ui.yaml', () => {
		const { config } = load({ 'groups.yaml': GROUPS });
		const w = addItemEdit(config, 'groups', 'family', { description: 'Family' });
		expect(w.rel).toBe('ui.yaml');
		expect(w.before).toBeNull();
		expect(w.after).toBe('version: 1\ngroups:\n  family:\n    description: Family\n');
		expect(() => addItemEdit(config, 'groups', 'admins', {})).toThrow(ConfigWriteError);
	});

	it('refuses writes that break the config or remove the last admin group', () => {
		const { config } = load({ 'groups.yaml': GROUPS });
		const bad = setValueEdit(config, 'groups.admins', ['groups', 'admins', 'leavable'], 'yes');
		expect(() => checkWrites(config, [bad])).toThrow('That change would break the config');
		const noAdmin = setValueEdit(config, 'groups.admins', ['groups', 'admins', 'permissions'], []);
		expect(() => checkWrites(config, [noAdmin])).toThrow(ConfigWriteError);
		const ok = setValueEdit(config, 'groups.admins', ['groups', 'admins', 'description'], 'Admins');
		expect(() => checkWrites(config, [ok], { actorGroups: ['family'] })).toThrow(
			'That change would remove your own admin access'
		);
		expect(
			checkWrites(config, [ok], { actorGroups: ['admins'] }).groups.get('admins')?.description
		).toBe('Admins');
	});

	it('changes values in place, keeping trailing comments and flow lists', () => {
		const text = `version: 1
clients:
  wiki:
    name: Wiki # shown on the portal
    redirect_uris: [https://w.example/cb, https://w.example/cb2] # both
    allowed_groups:
      - admins # the admins
      - family
`;
		const { config } = load({ 'groups.yaml': GROUPS + '  family: {}\n', 'c.yaml': text });
		const w1 = setValueEdit(config, 'clients.wiki', ['clients', 'wiki', 'name'], 'Docs');
		expect(w1.after).toContain('name: Docs # shown on the portal');
		const w2 = setValueEdit(
			config,
			'clients.wiki',
			['clients', 'wiki', 'redirect_uris'],
			['https://w.example/cb', 'https://w.example/cb3']
		);
		expect(w2.after).toContain(
			'redirect_uris: [https://w.example/cb, https://w.example/cb3] # both'
		);
		const w3 = setValueEdit(
			config,
			'clients.wiki',
			['clients', 'wiki', 'allowed_groups'],
			['admins']
		);
		expect(w3.after).toContain('      - admins # the admins\n');
		expect(w3.after).not.toContain('family');
	});

	it('refuses dropping admin levels below their floors', () => {
		const { config } = load({ 'groups.yaml': GROUPS });
		const basic = setValueEdit(config, 'admin', ['admin', 'level'], 'basic');
		expect(() => checkWrites(config, [basic])).toThrow(/single password/);
		const lower = setValueEdit(config, 'admin', ['admin'], {
			level: 'strong',
			sensitive_level: 'mfa'
		});
		expect(() => checkWrites(config, [lower])).toThrow(/ask for less/);
		const sensitiveBasic = setValueEdit(config, 'admin', ['admin', 'sensitive_level'], 'basic');
		expect(() => checkWrites(config, [sensitiveBasic])).toThrow(ConfigWriteError);
	});
});
