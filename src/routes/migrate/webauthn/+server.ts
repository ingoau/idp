// Passkey ceremonies for the move: register for the new address (on the new host), or sign
// in with an old-address passkey on the old host during the grace phase.
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PasskeyError } from '#lib/server/auth/passkeys.ts';
import { addFactors, createSession } from '#lib/server/auth/sessions.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { mayAddFactor } from '#lib/server/web/setup.ts';
import { currentLevel } from '#lib/server/auth/levels.ts';
import { getUser } from '#lib/server/services/directory.ts';
import { audit } from '#lib/server/services/audit.ts';
import { migrationInfo, roleOf } from '#lib/server/migration/index.ts';
import {
	finishNewHostRegistration,
	finishOldHostAuthentication,
	newHostRegistrationOptions,
	oldHostAuthenticationOptions
} from '#lib/server/migration/webauthn.ts';

export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
	const { rt } = locals;
	const body = await request.json().catch(() => ({}));
	const role = roleOf(rt.config, url.origin);
	const s = locals.session;
	try {
		switch (body.action) {
			case 'register-options': {
				if (role !== 'new') error(400, 'Open this on the new address');
				if (!s) error(401, 'Sign in first');
				if (!(await mayAddFactor(rt, s))) error(403, 'Sign in again first, then add the passkey.');
				return json(await newHostRegistrationOptions(rt, s.user));
			}
			case 'register-verify': {
				if (role !== 'new') error(400, 'Open this on the new address');
				if (!s) error(401, 'Sign in first');
				// Adding a credential needs a fresh sign-in (the handoff carries the old one's times).
				if (!(await mayAddFactor(rt, s))) error(403, 'Sign in again first, then add the passkey.');
				const key = await finishNewHostRegistration(rt, s.user.id, body.response, {
					userAgent: locals.userAgent,
					actor: { id: s.user.id, name: s.user.name, ip: locals.ip, via: 'portal' }
				});
				// The new passkey doesn't raise this session's level: it carries the old session's.
				if (currentLevel(rt.config, s.factors) === 'strong')
					await addFactors(rt, s.session.id, [
						{
							m: key.uv ? 'passkey' : 'security_key',
							at: Date.now(),
							uv: !!key.uv,
							synced: key.device_type === 'multiDevice'
						}
					]);
				return json({ ok: true, name: key.name });
			}
			case 'auth-options': {
				if (role !== 'old' || migrationInfo(rt.config).phase !== 'grace')
					error(400, 'Sign in the usual way');
				return json(await oldHostAuthenticationOptions(rt, url.origin));
			}
			case 'auth-verify': {
				if (role !== 'old' || migrationInfo(rt.config).phase !== 'grace')
					error(400, 'Sign in the usual way');
				const r = await finishOldHostAuthentication(rt, body.response);
				const user = await getUser(rt, r.userId);
				if (!user || user.disabled_at)
					error(403, 'This account is turned off. Ask whoever runs this for help.');
				const factor = {
					m: r.uv ? ('passkey' as const) : ('security_key' as const),
					at: Date.now(),
					uv: r.uv,
					synced: r.synced
				};
				const { token } = await createSession(rt, r.userId, [factor], {
					ip: locals.ip,
					userAgent: locals.userAgent,
					remember: false
				});
				setSessionCookie(rt, cookies, token, false);
				await audit(rt, {
					action: 'signin.success',
					actor: {
						id: user.id,
						name: user.name,
						ip: locals.ip,
						userAgent: locals.userAgent,
						via: 'sign-in'
					},
					details: { methods: ['passkey'], migration: true }
				});
				return json({ ok: true });
			}
		}
	} catch (e) {
		if (e instanceof PasskeyError) error(400, e.message);
		if ((e as { status?: number })?.status) throw e;
		rt.log.warn({ err: e }, 'migration passkey ceremony failed');
		error(400, 'That didn’t work. Try again.');
	}
	error(400, 'Unknown action');
};
