import { describe, expect, it } from 'vitest';
import { openDb } from '../db/index.ts';
import type { Runtime } from '../runtime.ts';
import { load } from '../config/test-helpers.ts';
import {
	clientChecklist,
	createHandoff,
	migrationInfo,
	migrationUsers,
	redeemHandoff,
	removalWarning,
	roleOf
} from './index.ts';
import { graceRedirect } from './handoff.ts';

const cfg = (server: string) =>
	load({
		'a.yaml': `version: 1\nserver:\n${server}\ngroups:\n  admins:\n    permissions: [admin]\nclients:\n  wiki:\n    redirect_uris: [https://wiki.example/cb]\n    allowed_groups: [admins]\n`
	}).config;
const prepare = cfg('  url: https://auth.old.example\n  next_url: https://id.new.example');
const grace = cfg('  url: https://id.new.example\n  previous_urls: [https://auth.old.example]');
const done = cfg('  url: https://id.new.example');

function fakeRt(config = grace) {
	const { db } = openDb(':memory:');
	return { db, config } as unknown as Runtime;
}

async function user(
	rt: Runtime,
	username: string,
	opts: { password?: boolean; keys?: string[] } = {}
) {
	const id = crypto.randomUUID();
	await rt.db
		.insertInto('users')
		.values({
			id,
			username,
			name: username,
			email: null,
			email_verified: 0,
			avatar: null,
			password_hash: opts.password ? 'x' : null,
			password_set_at: null,
			created_at: 0,
			created_by: null,
			disabled_at: null,
			disabled_by: null,
			last_seen_at: null,
			enrol_required_since: null,
			grace_until: null,
			backup_prompt_dismissed: 0,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: 0
		})
		.execute();
	for (const rp of opts.keys ?? [])
		await rt.db
			.insertInto('passkeys')
			.values({
				id: crypto.randomUUID(),
				user_id: id,
				public_key: new Uint8Array(1),
				counter: 0,
				transports: null,
				name: 'k',
				aaguid: null,
				device_type: 'multiDevice',
				backed_up: 1,
				uv: 1,
				created_at: 0,
				last_used_at: null,
				rp_id: rp
			})
			.execute();
	return id;
}

describe('migration phases', () => {
	it('knows which address is old and new in each phase', () => {
		expect(migrationInfo(prepare)).toMatchObject({
			phase: 'prepare',
			newUrl: 'https://id.new.example',
			oldUrls: ['https://auth.old.example'],
			newRpId: 'id.new.example',
			oldRpIds: ['auth.old.example']
		});
		expect(migrationInfo(grace)).toMatchObject({
			phase: 'grace',
			newUrl: 'https://id.new.example',
			oldUrls: ['https://auth.old.example']
		});
		expect(migrationInfo(done).phase).toBe('none');
		expect(roleOf(grace, 'https://auth.old.example')).toBe('old');
		expect(roleOf(prepare, 'https://id.new.example')).toBe('new');
		expect(roleOf(prepare, 'https://evil.example')).toBe('other');
	});

	it('needs no passkey migration when a configured rp_id covers both hosts', () => {
		const c = load({
			'a.yaml':
				'version: 1\nserver:\n  url: https://auth.home.example\n  next_url: https://id.home.example\nauth:\n  rp_id: home.example\n'
		}).config;
		expect(migrationInfo(c).oldRpIds).toEqual([]);
	});

	it('only lets the old host serve handoffs during grace', () => {
		const rt = fakeRt(grace);
		expect(graceRedirect(rt, 'https://auth.old.example', '/apps?x=1')).toBe(
			'https://id.new.example/apps?x=1'
		);
		expect(graceRedirect(rt, 'https://auth.old.example', '/migrate/start?state=abc')).toBeNull();
		expect(graceRedirect(rt, 'https://auth.old.example', '/.well-known/webauthn')).toBeNull();
		// Apps' back-channel calls and forward auth keep working on the old address (C3).
		for (const p of [
			'/oidc/token',
			'/oidc/token/introspect',
			'/oidc/token/revoke',
			'/oidc/me',
			'/oidc/jwks',
			'/.well-known/openid-configuration',
			'/verify',
			'/verify/nginx'
		])
			expect(graceRedirect(rt, 'https://auth.old.example', p), p).toBeNull();
		expect(graceRedirect(rt, 'https://auth.old.example', '/oidc/auth?x=1')).toBe(
			'https://id.new.example/oidc/auth?x=1'
		);
		expect(graceRedirect(rt, 'https://id.new.example', '/apps')).toBeNull();
		expect(graceRedirect(fakeRt(prepare), 'https://auth.old.example', '/apps')).toBeNull();
	});
});

describe('handoff codes', () => {
	it('are single use and bound to the state', async () => {
		const rt = fakeRt();
		const id = await user(rt, 'ann');
		const code = await createHandoff(rt, id, 'state-1');
		expect(await redeemHandoff(rt, code, 'state-2')).toBeNull();
		expect(await redeemHandoff(rt, code, 'state-1')).toBe(id);
		expect(await redeemHandoff(rt, code, 'state-1')).toBeNull();
		expect(await redeemHandoff(rt, 'made-up', 'state-1')).toBeNull();
	});

	it('expire after about a minute', async () => {
		const rt = fakeRt();
		const id = await user(rt, 'ann');
		const code = await createHandoff(rt, id, 's');
		await rt.db
			.updateTable('handoffs')
			.set({ expires_at: Date.now() - 1 })
			.execute();
		expect(await redeemHandoff(rt, code, 's')).toBeNull();
	});
});

describe('close-out', () => {
	it('lists who has moved, passkey-only people first', async () => {
		const rt = fakeRt();
		await user(rt, 'moved', { keys: ['auth.old.example', 'id.new.example'] });
		await user(rt, 'pwuser', { password: true, keys: ['auth.old.example'] });
		await user(rt, 'stuck', { keys: ['auth.old.example'] });
		await user(rt, 'nokeys', { password: true });
		const users = await migrationUsers(rt.db, migrationInfo(grace));
		expect(users.map((u) => [u.username, u.migrated, u.passkeyOnly])).toEqual([
			['stuck', false, true],
			['pwuser', false, false],
			['moved', true, true]
		]);
	});

	it('warns when removing previous_urls strands people', async () => {
		const rt = fakeRt();
		await user(rt, 'moved', { keys: ['auth.old.example', 'id.new.example'] });
		await user(rt, 'pwuser', { password: true, keys: ['auth.old.example'] });
		await user(rt, 'stuck', { keys: ['auth.old.example'] });
		expect(await removalWarning(rt.db, grace, grace)).toBeNull();
		const w = await removalWarning(rt.db, grace, done);
		expect(w).toMatchObject({ removed: ['auth.old.example'], unmigrated: 2, passkeyOnly: 1 });
		expect(w!.message).toMatch(/1 of them has only passkeys/);
	});

	it('ticks off clients once they log in against the new issuer', async () => {
		const rt = fakeRt();
		await rt.db
			.insertInto('client_state')
			.values({
				client_key: 'wiki',
				generation: 1,
				prev_generation: null,
				prev_valid_until: null,
				issuer_seen: 'https://auth.old.example',
				issuer_seen_at: 1,
				last_login_at: 1
			})
			.execute();
		expect((await clientChecklist(rt))[0]).toMatchObject({ key: 'wiki', done: false });
		await rt.db
			.updateTable('client_state')
			.set({ issuer_seen: 'https://id.new.example' })
			.execute();
		expect((await clientChecklist(rt))[0]).toMatchObject({ key: 'wiki', done: true });
	});
});
