// Passkey ceremonies for sign-in, step-up, sudo and registration.
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireJsonSameOrigin } from '#lib/server/web/guard.ts';
import {
	authenticationOptions,
	finishAuthentication,
	registrationOptions,
	finishRegistration,
	PasskeyError
} from '#lib/server/auth/passkeys.ts';
import {
	createSession,
	addFactors,
	revokeAllSessions,
	revokeSession
} from '#lib/server/auth/sessions.ts';
import { revokeAllGrants } from '#lib/server/oidc/backchannel.ts';
import { capability, currentLevel, levelOptions } from '#lib/server/auth/levels.ts';
import { enrolled } from '#lib/server/auth/enrolment.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { getUser } from '#lib/server/services/directory.ts';
import { audit } from '#lib/server/services/audit.ts';
import { signins } from '#lib/server/metrics.ts';
import { setupContext, soleFactor } from '#lib/server/web/setup.ts';

export const POST: RequestHandler = async (event) => {
	const { locals, request, cookies } = event;
	const { rt } = locals;
	const refused = requireJsonSameOrigin(event);
	if (refused) return refused;
	const body = await request.json();
	const s = locals.session;
	try {
		switch (body.action) {
			case 'auth-options': {
				// Sign-in is discoverable; step-up and sudo are bound to the signed-in user.
				const bound = body.purpose === 'stepup' || body.purpose === 'sudo';
				if (bound && !s) error(401, 'Sign in first');
				return json(
					await authenticationOptions(rt, {
						userId: bound ? s!.user.id : undefined,
						uv: body.uv === 'required' ? 'required' : 'preferred'
					})
				);
			}
			case 'auth-verify': {
				const r = await finishAuthentication(rt, body.response);
				const user = await getUser(rt, r.userId);
				if (!user || user.disabled_at)
					error(403, 'This account is turned off. Ask whoever runs this for help.');
				const factor = {
					m: r.uv ? ('passkey' as const) : ('security_key' as const),
					at: Date.now(),
					uv: r.uv,
					synced: r.passkey.device_type === 'multiDevice'
				};
				if (s && s.user.id === r.userId) {
					await addFactors(rt, s.session.id, [factor]);
					if (body.purpose === 'sudo')
						await audit(rt, {
							action: 'admin.unlocked',
							actor: { id: s.user.id, name: s.user.name, ip: locals.ip, via: 'admin-ui' }
						});
				} else {
					if (body.purpose === 'sudo' || body.purpose === 'stepup')
						error(403, 'That passkey belongs to a different account.');
					if (s) await revokeSession(rt, s.session.id, 'switched account');
					const { token } = await createSession(rt, r.userId, [factor], {
						ip: locals.ip,
						userAgent: locals.userAgent,
						remember: true
					});
					setSessionCookie(rt, cookies, token, true);
					cookies.delete('idp_login', { path: '/' });
				}
				signins.inc({ method: 'passkey', result: 'ok' });
				return json({ ok: true, uv: r.uv });
			}
			case 'register-options': {
				const ctx = await setupContext(event);
				if (!ctx) error(401, 'Sign in first');
				return json(
					await registrationOptions(rt, ctx.user, {
						uv: body.uv === 'required' ? 'required' : 'preferred'
					})
				);
			}
			case 'register-verify': {
				const ctx = await setupContext(event);
				if (!ctx) error(401, 'Sign in first');
				// A setup link is used up here, once, before the ceremony (parallel tries lose).
				if (ctx.claim && !(await ctx.claim())) error(401, 'That link has been used');
				const capBefore = capability(await enrolled(rt, ctx.user.id), levelOptions(rt.config));
				let key: Awaited<ReturnType<typeof finishRegistration>>;
				try {
					key = await finishRegistration(rt, ctx.user.id, body.response, {
						name: body.name,
						userAgent: locals.userAgent,
						actor: { id: ctx.user.id, name: ctx.user.name, ip: locals.ip, via: 'portal' }
					});
				} catch (e) {
					await ctx.release?.();
					throw e;
				}
				const now = Date.now();
				const factor = {
					m: key.uv ? ('passkey' as const) : ('security_key' as const),
					at: now,
					uv: !!key.uv,
					synced: key.device_type === 'multiDevice'
				};
				if (ctx.via === 'session') {
					// A signed-in person adding a passkey: it only counts as a sign-in when the
					// session was already strong, or when nothing they had could reach strong (an
					// enrolment; adding it needed a fresh sign-in already). Otherwise an older or
					// weaker session would turn itself strong by registering a key.
					const cur = currentLevel(rt.config, s!.factors);
					if (cur === 'strong' || capBefore !== 'strong')
						await addFactors(rt, s!.session.id, [factor]);
				} else {
					// From a setup link or an invite: a new session. It vouches for the account
					// ("link", so the person can add a backup right away) only when this passkey is
					// the account's only way in, and never for a reset.
					const vouch =
						(ctx.via === 'invite' || (ctx.via === 'link' && ctx.purpose !== 'reset')) &&
						(await soleFactor(rt, ctx.user.id, 'passkey'));
					if (s) await revokeSession(rt, s.session.id, 'switched account');
					const { token, session } = await createSession(
						rt,
						ctx.user.id,
						vouch ? [factor, { m: 'link', at: now }] : [factor],
						{ ip: locals.ip, userAgent: locals.userAgent }
					);
					setSessionCookie(rt, cookies, token, true);
					if (ctx.via === 'link' && ctx.purpose === 'reset') {
						// A reset ends every other session and the apps' refresh tokens.
						await revokeAllSessions(rt, ctx.user.id, 'reset with a setup link', {
							except: session.id
						});
						await revokeAllGrants(rt, ctx.user.id);
					}
					if (ctx.via === 'invite')
						await audit(rt, {
							action: 'invite.redeemed',
							actor: { id: ctx.user.id, name: ctx.user.name, ip: locals.ip, via: 'portal' },
							target: { type: 'user', id: ctx.user.id, name: ctx.user.name },
							details: { factor: 'passkey' }
						});
				}
				await ctx.done?.();
				return json({
					ok: true,
					id: key.id,
					name: key.name,
					synced: key.device_type === 'multiDevice',
					provider: key.aaguid
				});
			}
		}
	} catch (e) {
		if (e instanceof PasskeyError) error(400, e.message);
		if ((e as { status?: number })?.status) throw e;
		rt.log.warn({ err: e }, 'passkey ceremony failed');
		error(400, (e as Error).message || 'That didn’t work. Try again.');
	}
	error(400, 'Unknown action');
};
