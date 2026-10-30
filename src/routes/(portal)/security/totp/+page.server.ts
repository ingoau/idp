import { fail, redirect } from '@sveltejs/kit';
import QRCode from 'qrcode';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import { enableTotp, newTotpSecret, totpUri } from '#lib/server/auth/factors.ts';
import { notifyNewFactor } from '#lib/server/auth/passkeys.ts';
import { addFactors } from '#lib/server/auth/sessions.ts';
import { reserve, failReserved, succeed } from '#lib/server/auth/ratelimit.ts';
import { signToken, verifyToken } from '#lib/server/crypto.ts';
import { actorOf } from '#lib/server/web/guard.ts';
import { requireFactorChange, returnTo } from '../factor.server.ts';

const COOKIE = 'idp_totp_setup';

/** The secret being set up lives in a short-lived signed cookie, so a wrong code keeps the same QR. */
function pendingSecret(event: RequestEvent, userId: string): string {
	const { rt } = event.locals;
	const t = event.cookies.get(COOKIE);
	const claim = t ? verifyToken<{ u: string; s: string }>(rt.keys, 'totp-enrol', t) : null;
	if (claim && claim.u === userId) return claim.s;
	const secret = newTotpSecret();
	event.cookies.set(COOKIE, signToken(rt.keys, 'totp-enrol', { u: userId, s: secret }, 15 * 60e3), {
		path: '/security/totp',
		httpOnly: true,
		sameSite: 'lax',
		secure: rt.config.url.startsWith('https://'),
		maxAge: 15 * 60
	});
	return secret;
}

export const load: PageServerLoad = async (event) => {
	const s = await requireFactorChange(event);
	const { rt } = event.locals;
	const secret = pendingSecret(event, s.user.id);
	const uri = totpUri(rt, secret, s.user.username);
	const svg = await QRCode.toString(uri, {
		type: 'svg',
		margin: 0,
		errorCorrectionLevel: 'M',
		color: { dark: '#18181b', light: '#ffffff' }
	});
	const existing = await rt.db
		.selectFrom('totp')
		.select('user_id')
		.where('user_id', '=', s.user.id)
		.executeTakeFirst();
	return {
		qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
		// Raw: the page groups it for reading (grouping here too doubled the spaces).
		secret,
		uri,
		replacing: !!existing,
		returnTo: returnTo(event)
	};
};

export const actions: Actions = {
	default: async (event) => {
		const s = await requireFactorChange(event);
		const { rt } = event.locals;
		const code = String((await event.request.formData()).get('code') ?? '').replace(/\D/g, '');
		if (code.length !== 6) return fail(400, { error: 'Enter the 6 digits your app shows' });
		// Reserved before checking, so parallel guesses all count.
		const limit = await reserve(rt, 'totp-setup', s.user.id, event.locals.ip);
		if (!limit.ok) return fail(429, { error: 'Too many tries. Wait a minute and try again.' });
		const secret = pendingSecret(event, s.user.id);
		if (!(await enableTotp(rt, s.user.id, secret, code, actorOf(event)))) {
			await failReserved(rt, 'totp-setup', s.user.id, event.locals.ip);
			return fail(400, {
				error: 'That code didn’t match. Check the time on your phone, then try the newest code.'
			});
		}
		await succeed(rt, 'totp-setup', s.user.id, event.locals.ip);
		// A correct code from the new app counts as using it, like a fresh passkey does.
		await addFactors(rt, s.session.id, [{ m: 'totp', at: Date.now() }]);
		event.cookies.delete(COOKIE, { path: '/security/totp' });
		await notifyNewFactor(rt, s.user.id, 'totp');
		redirect(303, returnTo(event));
	}
};
