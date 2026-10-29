import { describe, expect, it } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { flowActions } from './signin.ts';
import { testRt, addUser, fakeEvent } from './test-rt.ts';
import { signToken } from '../crypto.ts';

const cfg = (login: boolean, passkeysOnly = false) => ({
	'idp.yaml': `
version: 1
smtp: { host: smtp.example, from: idp@example.com }
auth:
  email_otp: { login: ${login} }
  passkeys_only: ${passkeysOnly}
`
});

async function run(files: Record<string, string>, action: 'emailSend' | 'emailVerify') {
	const rt = testRt(files);
	expect(rt.config.smtp).toBeTruthy();
	await addUser(rt, { username: 'sam', email: 'sam@example.com', email_verified: 1 });
	const login = signToken(rt.keys, 'login', { login: 'sam' }, 60e3);
	const ev = fakeEvent(rt, { cookies: { idp_login: login }, url: 'http://localhost:5173/signin' });
	(ev as unknown as { request: Request }).request = new Request('http://localhost:5173/signin', {
		method: 'POST',
		body: new URLSearchParams({ code: '123456' })
	});
	const actions = flowActions(() => ({ kind: 'portal', returnTo: '/' }));
	try {
		return await actions[action](ev);
	} catch (e) {
		return e;
	}
}

describe('email codes honour the config server-side', () => {
	for (const [name, files] of [
		['email_otp.login: false', cfg(false)],
		['passkeys_only', cfg(true, true)]
	] as const) {
		it(`${name}: emailSend and emailVerify are refused`, async () => {
			expect(isActionFailure(await run(files, 'emailSend'))).toBe(true);
			expect(isActionFailure(await run(files, 'emailVerify'))).toBe(true);
		});
	}
});
