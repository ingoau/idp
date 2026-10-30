import { describe, expect, it } from 'vitest';
import { runImport } from './common.ts';
import { addUser, testRt } from '../web/test-rt.ts';

const actor = { id: null, name: 'test', via: 'cli' } as const;

describe('runImport', () => {
	it('imports people disabled in the source as disabled, without a setup link', async () => {
		const rt = testRt();
		const report = await runImport(
			rt,
			{
				users: [
					{ username: 'sleepy', name: 'Sleepy', email: 'z@x.example', groups: [], disabled: true },
					{ username: 'awake', name: 'Awake', email: 'a@x.example', groups: [] }
				],
				skipped: []
			},
			{ source: 'test', actor, includeDisabled: true }
		);
		const by = Object.fromEntries(report.created.map((r) => [r.username, r]));
		expect(by.sleepy).toMatchObject({ disabled: true, emailed: false });
		expect(by.sleepy.link).toBeUndefined();
		expect(by.awake.link).toBeTruthy();
		const users = await rt.db.selectFrom('users').select(['username', 'disabled_at']).execute();
		const u = Object.fromEntries(users.map((x) => [x.username, x.disabled_at]));
		expect(u.sleepy).toBeTruthy();
		expect(u.awake).toBeNull();
		const links = await rt.db.selectFrom('setup_links').select('user_id').execute();
		expect(links.map((l) => l.user_id)).toEqual([by.awake.id]);
	});

	it('doesn’t treat two people without an email as the same person', async () => {
		const rt = testRt();
		await addUser(rt, { username: 'sam', email: null });
		const report = await runImport(
			rt,
			{
				users: [{ username: 'sam', name: 'Other Sam', email: null, groups: ['admins'] }],
				skipped: []
			},
			{ source: 'test', actor }
		);
		expect(report.updated).toEqual([]);
		expect(report.skipped).toEqual([{ username: 'sam', reason: 'username already exists' }]);
	});
});
