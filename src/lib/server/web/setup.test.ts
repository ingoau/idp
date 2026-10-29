import { describe, expect, it } from 'vitest';
import { setupContext, SETUP_COOKIE } from './setup.ts';
import { signToken, sha256 } from '../crypto.ts';
import { testRt, addUser, fakeEvent } from './test-rt.ts';

async function link(rt: ReturnType<typeof testRt>, userId: string, purpose = 'setup') {
	await rt.db
		.insertInto('setup_links')
		.values({
			id: `l-${userId}-${purpose}`,
			token_hash: sha256(`${userId}${purpose}`),
			user_id: userId,
			purpose,
			created_by: null,
			created_at: Date.now(),
			expires_at: Date.now() + 3600e3,
			used_at: null,
			revoked_at: null
		})
		.execute();
	return `l-${userId}-${purpose}`;
}

describe('setupContext (who may register a passkey)', () => {
	it('rejects the idp_login cookie replayed as idp_setup', async () => {
		const rt = testRt();
		const victim = await addUser(rt, { password_hash: 'x' });
		const login = signToken(rt.keys, 'login', { login: 'victim', userId: victim }, 60e3);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: login } }))).toBeNull();
	});

	it('rejects untyped/legacy claims and claims without a live origin', async () => {
		const rt = testRt();
		const victim = await addUser(rt, { password_hash: 'x' });
		const legacy = signToken(rt.keys, 'setup', { userId: victim, linkId: null }, 60e3);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: legacy } }))).toBeNull();
		// An "invite" claim for an account that already has a password.
		const invite = signToken(rt.keys, 'setup', { userId: victim, via: 'invite' }, 60e3);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: invite } }))).toBeNull();
		// A wizard claim with no live bootstrap token.
		const wiz = signToken(
			rt.keys,
			'setup',
			{ userId: victim, via: 'wizard', b: sha256('t') },
			60e3
		);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: wiz } }))).toBeNull();
		// A link claim naming someone else's link.
		const other = await addUser(rt);
		const l = await link(rt, other);
		const wrong = signToken(rt.keys, 'setup', { userId: victim, via: 'link', linkId: l }, 60e3);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: wrong } }))).toBeNull();
	});

	it('accepts a live setup link, an unclaimed invite account and a live wizard', async () => {
		const rt = testRt();
		const u = await addUser(rt);
		const l = await link(rt, u);
		const ok = signToken(rt.keys, 'setup', { userId: u, via: 'link', linkId: l }, 60e3);
		expect((await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: ok } })))?.user.id).toBe(
			u
		);
		const inv = signToken(rt.keys, 'setup', { userId: u, via: 'invite' }, 60e3);
		expect((await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: inv } })))?.user.id).toBe(
			u
		);
		await rt.db
			.insertInto('kv')
			.values({
				key: 'bootstrap',
				value: JSON.stringify({ hash: sha256('boot'), expires: Date.now() + 60e3 }),
				updated_at: Date.now()
			})
			.execute();
		const wiz = signToken(rt.keys, 'setup', { userId: u, via: 'wizard', b: sha256('boot') }, 60e3);
		expect((await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: wiz } })))?.user.id).toBe(
			u
		);
	});

	it('a reset link does not get around an existing second factor', async () => {
		const rt = testRt();
		const u = await addUser(rt, { password_hash: 'x' });
		await rt.db
			.insertInto('totp')
			.values({ user_id: u, secret_enc: 'x', created_at: Date.now(), last_step: 0 })
			.execute();
		const l = await link(rt, u, 'reset');
		const claim = signToken(rt.keys, 'setup', { userId: u, via: 'link', linkId: l }, 60e3);
		expect(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: claim } }))).toBeNull();
		const passed = signToken(
			rt.keys,
			'setup',
			{ userId: u, via: 'link', linkId: l, second: true },
			60e3
		);
		expect(
			(await setupContext(fakeEvent(rt, { cookies: { [SETUP_COOKIE]: passed } })))?.user.id
		).toBe(u);
	});
});
