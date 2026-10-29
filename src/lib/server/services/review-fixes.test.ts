// Regressions: grant revocation by account/client, delete/disable, retention pruning,
// redirect-block bounds, webhook lanes, icon helpers, client secrets failing closed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Runtime } from '../runtime.ts';
import { onAccessMaybeLost, revokeGrantsForIds } from '../oidc/backchannel.ts';
import { deleteUser, disableUser } from './accounts.ts';
import { pruneRetained } from './housekeeping.ts';
import { MAX_BLOCKS_PER_CLIENT, recordRedirectBlock, sameSite } from '../oidc/redirects.ts';
import { deliverDue } from './webhooks.ts';
import { FetchLimiter, iconHeaders, MissCache } from '../icons.ts';
import { clientSecret } from '../oidc/provider.ts';
import { dbInUse } from '../../../cli/backup.ts';
import { expireJoinRequests } from './requests.ts';

const dirs: string[] = [];
const rts: Runtime[] = [];
afterEach(async () => {
	vi.unstubAllGlobals();
	for (const rt of rts.splice(0)) await rt.stop();
	for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const CONFIG = `version: 1
server:
  url: https://id.example
groups:
  admins:
    permissions: [admin]
  family: {}
clients:
  wiki:
    redirect_uris: [https://wiki.example/cb]
    url: https://wiki.example
    allowed_groups: [family]
  envy:
    redirect_uris: [https://envy.example/cb]
    allowed_groups: [family]
    secret: { env: IDP_TEST_MISSING_SECRET }
webhooks:
  slow:
    url: https://slow.example/hook
  fast:
    url: https://fast.example/hook
`;

async function make() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-svc-'));
	dirs.push(root);
	const configDir = path.join(root, 'config.d');
	fs.mkdirSync(configDir);
	fs.writeFileSync(path.join(configDir, 'a.yaml'), CONFIG);
	const rt = new Runtime({
		configDir,
		dataDir: path.join(root, 'data'),
		services: false,
		watch: false
	});
	rts.push(rt);
	await rt.configs.init();
	return rt;
}

async function user(rt: Runtime, id: string, groups: string[] = []) {
	await rt.db
		.insertInto('users')
		.values({ id, username: id, name: id, email: null, created_at: 1 } as never)
		.execute();
	for (const g of groups)
		await rt.db
			.insertInto('memberships')
			.values({
				user_id: id,
				group_key: g,
				source: 'admin',
				upstream: null,
				added_by: null,
				added_at: 1
			})
			.execute();
}

async function grant(rt: Runtime, id: string, accountId: string, clientId: string) {
	const row = (model: string, key: string, payload: object, grantId: string | null) => ({
		id: `${model}:${key}`,
		model,
		payload: JSON.stringify(payload),
		expires_at: Date.now() + 1e6,
		grant_id: grantId,
		user_code: null,
		uid: null,
		consumed_at: null,
		account_id: accountId,
		client_id: clientId
	});
	await rt.db
		.insertInto('oidc_store')
		.values([
			row('Grant', id, { accountId, clientId }, null),
			row('RefreshToken', `rt-${id}`, { accountId, clientId, grantId: id }, id)
		])
		.execute();
}

const tokens = (rt: Runtime) =>
	rt.db
		.selectFrom('oidc_store')
		.select('id')
		.orderBy('id')
		.execute()
		.then((r) => r.map((x) => x.id));

describe('grants and access', () => {
	it('revokes grants by account and client without touching others', async () => {
		const rt = await make();
		await grant(rt, 'g1', 'u1', 'wiki');
		await grant(rt, 'g2', 'u2', 'wiki');
		await grant(rt, 'g3', 'u1', 'envy');
		await revokeGrantsForIds(rt, 'u1', ['wiki']);
		expect(await tokens(rt)).toEqual([
			'Grant:g2',
			'Grant:g3',
			'RefreshToken:rt-g2',
			'RefreshToken:rt-g3'
		]);
	});

	it('drops refresh tokens for apps a user can no longer open, signed in or not', async () => {
		const rt = await make();
		await user(rt, 'u1', []);
		await grant(rt, 'g1', 'u1', 'wiki');
		await onAccessMaybeLost(rt, 'u1');
		expect(await tokens(rt)).toEqual([]);
	});

	it('re-checks access after a config change takes a group off an app', async () => {
		const rt = await make();
		await user(rt, 'u1', ['family']);
		await grant(rt, 'g1', 'u1', 'wiki');
		const { onConfigAccessChange } = await import('../oidc/backchannel.ts');
		const prev = rt.config;
		fs.writeFileSync(
			path.join(rt.opts.configDir, 'a.yaml'),
			CONFIG.replace(
				'url: https://wiki.example\n    allowed_groups: [family]',
				'url: https://wiki.example\n    allowed_groups: [admins]'
			)
		);
		await rt.configs.reload();
		await onConfigAccessChange(rt, prev);
		expect(await tokens(rt)).toEqual([]);
	});

	it('disable revokes offline grants; delete checks the last admin up front', async () => {
		const rt = await make();
		await user(rt, 'boss', ['admins']);
		await user(rt, 'u1', ['family']);
		await grant(rt, 'g1', 'u1', 'wiki');
		const actor = { id: 'boss', name: 'Boss' };
		await disableUser(rt, 'u1', actor);
		expect(await tokens(rt)).toEqual([]);
		await expect(deleteUser(rt, 'boss', { id: 'x', name: 'x' })).rejects.toThrow(/last admin/);
		expect(
			await rt.db
				.selectFrom('memberships')
				.select('group_key')
				.where('user_id', '=', 'boss')
				.execute()
		).toHaveLength(1);
		// A disabled admin doesn't count as another admin.
		await user(rt, 'old', ['admins']);
		await rt.db.updateTable('users').set({ disabled_at: 1 }).where('id', '=', 'old').execute();
		await expect(deleteUser(rt, 'boss', actor)).rejects.toThrow(/last admin/);
		await deleteUser(rt, 'u1', actor);
		expect(
			await rt.db.selectFrom('memberships').select('user_id').where('user_id', '=', 'u1').execute()
		).toEqual([]);
	});

	it('fails closed when a configured secret env var is missing', async () => {
		const rt = await make();
		delete process.env.IDP_TEST_MISSING_SECRET;
		const envy = rt.config.clients.get('envy')!;
		const { deriveClientSecret } = await import('../crypto.ts');
		const s = await clientSecret(rt, envy);
		expect(s).not.toBe(deriveClientSecret(rt.keys, 'envy', 1));
		expect(s.length).toBeGreaterThan(30);
	});
});

describe('retention', () => {
	it('prunes old rows and keeps recent ones', async () => {
		const rt = await make();
		await user(rt, 'u1');
		const now = Date.now();
		const old = now - 400 * 86400e3;
		await rt.db
			.insertInto('client_logins')
			.values({
				session_id: 'gone',
				client_key: 'wiki',
				user_id: 'u1',
				sid: null,
				oidc_session: null,
				at: old
			})
			.execute();
		await rt.db
			.insertInto('webhook_deliveries')
			.values([
				{
					id: 'd1',
					webhook: 'slow',
					event: 'x',
					payload: '{}',
					status: 'delivered',
					attempts: 1,
					created_at: old
				},
				{
					id: 'd2',
					webhook: 'slow',
					event: 'x',
					payload: '{}',
					status: 'pending',
					attempts: 1,
					created_at: old,
					next_attempt_at: now + 1e9
				}
			] as never)
			.execute();
		await rt.db
			.insertInto('notifications')
			.values([
				{ id: 'n1', user_id: 'u1', kind: 'k', data: '{}', created_at: old, read_at: old },
				{ id: 'n2', user_id: 'u1', kind: 'k', data: '{}', created_at: now, read_at: null }
			])
			.execute();
		await rt.db
			.insertInto('join_requests')
			.values([
				{
					id: 'j1',
					user_id: 'u1',
					group_key: 'family',
					created_at: old,
					expires_at: old,
					status: 'denied',
					decided_by: null,
					decided_at: old
				},
				{
					id: 'j2',
					user_id: 'u1',
					group_key: 'family',
					created_at: old,
					expires_at: old,
					status: 'pending',
					decided_by: null,
					decided_at: null
				}
			])
			.execute();
		await pruneRetained(rt, now);
		expect(await rt.db.selectFrom('client_logins').selectAll().execute()).toEqual([]);
		expect(
			(await rt.db.selectFrom('webhook_deliveries').select('id').execute()).map((r) => r.id)
		).toEqual(['d2']);
		expect(
			(await rt.db.selectFrom('notifications').select('id').execute()).map((r) => r.id)
		).toEqual(['n2']);
		expect(
			(await rt.db.selectFrom('join_requests').select('id').execute()).map((r) => r.id)
		).toEqual(['j2']);
		const events: { type: string }[] = [];
		rt.bus.subscribe((e) => events.push(e));
		await expireJoinRequests(rt);
		expect(
			(await rt.db.selectFrom('join_requests').select('status').executeTakeFirstOrThrow()).status
		).toBe('expired');
		expect(events.map((e) => e.type)).toContain('requests-changed');
	});
});

describe('redirect blocks', () => {
	it('offers one-click allow only for plain paths, and stays bounded per client', async () => {
		expect(sameSite('https://wiki.example', 'https://wiki.example/cb2')).toBe(true);
		expect(sameSite('https://wiki.example', 'https://wiki.example/cb?next=https://evil')).toBe(
			false
		);
		expect(sameSite('https://wiki.example', 'https://wiki.example/cb#x')).toBe(false);
		const rt = await make();
		for (let i = 0; i < MAX_BLOCKS_PER_CLIENT + 5; i++)
			await recordRedirectBlock(rt, 'wiki', `https://x.example/${i}`);
		const rows = await rt.db.selectFrom('redirect_blocks').select('uri').execute();
		expect(rows).toHaveLength(MAX_BLOCKS_PER_CLIENT);
		expect(rows.map((r) => r.uri)).toContain(`https://x.example/${MAX_BLOCKS_PER_CLIENT + 4}`);
	});
});

describe('webhooks', () => {
	it('a dead endpoint does not hold up the others', async () => {
		const rt = await make();
		const now = Date.now();
		await rt.db
			.insertInto('webhook_deliveries')
			.values(
				['s1', 's2', 'f1'].map((id) => ({
					id,
					webhook: id.startsWith('s') ? 'slow' : 'fast',
					event: 'x',
					payload: '{}',
					status: 'pending',
					attempts: 0,
					next_attempt_at: now - 1000,
					created_at: now
				}))
			)
			.execute();
		const calls: string[] = [];
		vi.stubGlobal('fetch', async (url: string) => {
			calls.push(url);
			if (url.includes('slow')) throw new Error('down');
			return new Response('ok');
		});
		// Another runtime's delivery may still be running (the worker is per process): wait.
		const rows = await vi.waitFor(async () => {
			await deliverDue(rt);
			const r = await rt.db
				.selectFrom('webhook_deliveries')
				.select(['id', 'status', 'attempts'])
				.orderBy('id')
				.execute();
			if (r[0].status !== 'delivered') throw new Error('not yet');
			return r;
		});
		expect(rows).toEqual([
			{ id: 'f1', status: 'delivered', attempts: 1 },
			{ id: 's1', status: 'pending', attempts: 1 },
			// The lane stops at the first failure, keeping order.
			{ id: 's2', status: 'pending', attempts: 0 }
		]);
		expect(calls.filter((c) => c.includes('slow'))).toHaveLength(1);
	});
});

describe('icons', () => {
	it('sets sandboxing headers and bounds misses and fetches', () => {
		const h = iconHeaders('image/svg+xml');
		expect(h['x-content-type-options']).toBe('nosniff');
		expect(h['content-security-policy']).toMatch(/default-src 'none'/);
		expect(h['content-disposition']).toBe('inline');
		const m = new MissCache(2, 1000);
		m.add('a', 0);
		m.add('b', 0);
		m.add('c', 0);
		expect(m.size).toBe(2);
		expect(m.has('a', 1)).toBe(false);
		expect(m.has('c', 2000)).toBe(false);
		const l = new FetchLimiter(2, 0);
		expect([l.take(0), l.take(0), l.take(0)]).toEqual([true, true, false]);
		expect(l.take(30e3)).toBe(true);
	});
});

describe('restore', () => {
	it('sees a database another connection holds', async () => {
		const rt = await make();
		const file = path.join(rt.opts.dataDir, 'idp.db');
		expect(dbInUse(file)).toBe(true);
		await rt.stop();
		expect(dbInUse(file)).toBe(false);
	});
});
