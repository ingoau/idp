import { describe, expect, it } from 'vitest';
import { generateSecret, generateSync } from 'otplib';
import { testRt, addUser } from '../web/test-rt.ts';
import { encrypt } from '../crypto.ts';
import { createEmailCode, verifyEmailCode, verifyUserTotp } from './factors.ts';

const rt = testRt();

describe('one-time codes are single use even when requests race (S13)', () => {
	it('TOTP: two parallel checks of one code, only one wins', async () => {
		const id = await addUser(rt);
		const secret = generateSecret();
		await rt.db
			.insertInto('totp')
			.values({ user_id: id, secret_enc: encrypt(rt.keys, secret), created_at: 0, last_step: 0 })
			.execute();
		const code = generateSync({ secret });
		const results = await Promise.all([1, 2, 3].map(() => verifyUserTotp(rt, id, code)));
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await verifyUserTotp(rt, id, code)).toBe(false);
	});

	it('email code: two parallel checks of one code, only one wins', async () => {
		const id = await addUser(rt, { email: 'race@example.com' });
		const code = await createEmailCode(rt, id, 'race@example.com', 'login');
		const results = await Promise.all([1, 2, 3].map(() => verifyEmailCode(rt, id, 'login', code)));
		expect(results.filter((r) => r.ok)).toHaveLength(1);
	});
});
