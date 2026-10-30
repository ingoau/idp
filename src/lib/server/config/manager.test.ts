// Config apply against a real database: renames move every kind of row (even onto keys with
// leftovers), orphans are reported, reloads are serialised, and a broken apply doesn't throw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Runtime } from '../runtime.ts';
import { deriveClientSecret } from '../crypto.ts';
import { clientSecret } from '../oidc/provider.ts';

const dirs: string[] = [];
const rts: Runtime[] = [];
afterEach(async () => {
	for (const rt of rts.splice(0)) await rt.stop();
	for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(text: string) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-mgr-'));
	dirs.push(root);
	const configDir = path.join(root, 'config.d');
	fs.mkdirSync(configDir);
	fs.writeFileSync(path.join(configDir, 'a.yaml'), text);
	const rt = new Runtime({
		configDir,
		dataDir: path.join(root, 'data'),
		services: false,
		watch: false
	});
	rts.push(rt);
	const write = (t: string) => fs.writeFileSync(path.join(configDir, 'a.yaml'), t);
	return { rt, write };
}

const base = (
	clientKey: string,
	renamed: string[],
	groupKey = 'family',
	groupRenamed: string[] = []
) => `version: 1
server:
  url: https://id.example
groups:
  admins:
    permissions: [admin]
  ${groupKey}:
    renamed_from: ${JSON.stringify(groupRenamed)}
attributes:
  shoe:
    type: string
clients:
  ${clientKey}:
    renamed_from: ${JSON.stringify(renamed)}
    redirect_uris: [https://wiki.example/cb]
    allowed_groups: [${groupKey}]
`;

async function addUser(rt: Runtime, id: string) {
	await rt.db
		.insertInto('users')
		.values({ id, username: id, name: id, email: null, created_at: 1 } as never)
		.execute();
}

describe('config manager', () => {
	it('moves rows on rename, even onto keys with leftover rows, and keeps the secret', async () => {
		const { rt, write } = setup(base('wiki', []));
		await rt.configs.init();
		await addUser(rt, 'u1');
		await addUser(rt, 'u2');
		const db = rt.db;
		const now = Date.now();
		const consent = (u: string, k: string) => ({
			user_id: u,
			client_key: k,
			scopes: '[]',
			claims: '[]',
			granted_at: now,
			updated_at: now
		});
		await db
			.insertInto('consents')
			.values([consent('u1', 'wiki'), consent('u1', 'docs'), consent('u2', 'wiki')])
			.execute();
		await db
			.insertInto('pins')
			.values([
				{ user_id: 'u1', item: 'wiki', position: 0 },
				{ user_id: 'u1', item: 'docs', position: 1 }
			])
			.execute();
		await db
			.insertInto('client_logins')
			.values({
				session_id: 's',
				client_key: 'wiki',
				user_id: 'u1',
				sid: null,
				oidc_session: null,
				at: now
			})
			.execute();
		await db
			.insertInto('redirect_blocks')
			.values({
				client_key: 'wiki',
				uri: 'https://x/cb',
				same_site: 0,
				count: 1,
				first_at: now,
				last_at: now,
				ref: 'r',
				user_id: null,
				resolved_at: null
			})
			.execute();
		await db.insertInto('client_state').values({ client_key: 'docs', generation: 9 }).execute();
		await db
			.updateTable('client_state')
			.set({ generation: 3 })
			.where('client_key', '=', 'wiki')
			.execute();
		await db
			.insertInto('memberships')
			.values([
				{
					user_id: 'u1',
					group_key: 'family',
					source: 'admin',
					upstream: null,
					added_by: null,
					added_at: now
				},
				{
					user_id: 'u1',
					group_key: 'kin',
					source: 'admin',
					upstream: null,
					added_by: null,
					added_at: now
				}
			])
			.execute();
		await db
			.insertInto('invites')
			.values({
				id: 'i1',
				token_hash: 'h',
				created_by: null,
				created_at: now,
				expires_at: now + 1e6,
				max_uses: 1,
				uses: 0,
				revoked_at: null,
				groups: '["family","admins"]',
				note: null
			})
			.execute();
		await db
			.insertInto('attribute_values')
			.values({ user_id: 'u1', attr_key: 'gone', value: '"x"', updated_at: now, updated_by: null })
			.execute();
		const before = await clientSecret(rt, rt.config.clients.get('wiki')!);

		write(base('docs', ['wiki'], 'kin', ['family']));
		const status = await rt.configs.reload(['a.yaml']);
		expect(status.ok).toBe(true);
		expect(
			status.plan
				.filter((l) => l.op === '>')
				.map((l) => `${l.kind}:${l.from}>${l.key}`)
				.sort()
		).toEqual(['client:wiki>docs', 'group:family>kin']);

		const docs = rt.config.clients.get('docs')!;
		expect(docs.ids).toEqual(['docs', 'wiki']);
		expect(docs.secretId).toBe('wiki');
		expect(await clientSecret(rt, docs)).toBe(before);
		expect(before).toBe(deriveClientSecret(rt.keys, 'wiki', 3));

		expect(
			await db.selectFrom('consents').select(['user_id', 'client_key']).orderBy('user_id').execute()
		).toEqual([
			{ user_id: 'u1', client_key: 'docs' },
			{ user_id: 'u2', client_key: 'docs' }
		]);
		expect((await db.selectFrom('pins').selectAll().execute()).map((p) => p.item)).toEqual([
			'docs'
		]);
		expect((await db.selectFrom('client_logins').selectAll().execute())[0].client_key).toBe('docs');
		expect((await db.selectFrom('redirect_blocks').selectAll().execute())[0].client_key).toBe(
			'docs'
		);
		expect(
			(
				await db.selectFrom('client_state').selectAll().where('client_key', '=', 'docs').execute()
			)[0].generation
		).toBe(3);
		expect(
			(
				await db.selectFrom('memberships').select('group_key').where('user_id', '=', 'u1').execute()
			).map((m) => m.group_key)
		).toEqual(['kin']);
		expect(
			JSON.parse((await db.selectFrom('invites').select('groups').executeTakeFirstOrThrow()).groups)
		).toEqual(['kin', 'admins']);
		// Orphan warnings survive apply().
		expect(rt.configs.problems.some((p) => /removed attribute gone/.test(p.message))).toBe(true);

		// Restarting with the same DB doesn't trip over anything.
		const again = await rt.configs.reload([]);
		expect(again.ok).toBe(true);
	});

	it('serialises concurrent reloads and reports a failing apply instead of throwing', async () => {
		const { rt, write } = setup(base('wiki', []));
		await rt.configs.init();
		write(base('wiki2', ['wiki']));
		const [a, b] = await Promise.all([rt.configs.reload(), rt.configs.reload()]);
		expect(a.ok && b.ok).toBe(true);
		expect(a.plan.some((l) => l.op === '>')).toBe(true);
		expect(b.plan).toEqual([]);
		// Break the DB under it: the reload resolves with ok: false.
		rt.sqlite.exec('DROP TABLE config_events');
		write(base('wiki3', ['wiki', 'wiki2']));
		const broken = await rt.configs.reload();
		expect(broken.ok).toBe(false);
		expect(broken.problems[0].message).toMatch(/couldn't be applied/);
		// Nothing of the failed apply stuck: the rename and the snapshot rolled back together,
		// and the running config is still the last one that committed.
		expect(rt.config.clients.has('wiki2')).toBe(true);
		const state = await rt.db.selectFrom('client_state').select('client_key').execute();
		expect(state.map((s) => s.client_key)).not.toContain('wiki3');
		const snap = await rt.db.selectFrom('config_snapshots').select('text').execute();
		expect(snap[0].text).toContain('wiki2:');
	});
});
