import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { revokeSession, sessionCookieName } from '#lib/server/auth/sessions.ts';
import { backchannelForSessions } from '#lib/server/oidc/backchannel.ts';
import { audit } from '#lib/server/services/audit.ts';
import { FA_COOKIE } from '#lib/server/forwardauth/verify.ts';

export const POST: RequestHandler = async ({ locals, cookies }) => {
	const { rt, session } = locals;
	let apps = 0;
	if (session) {
		apps = await backchannelForSessions(rt, session.user.id, [session.session.id]);
		await revokeSession(rt, session.session.id, 'signed out');
		await audit(rt, {
			action: 'signout',
			actor: { id: session.user.id, name: session.user.name, ip: locals.ip, via: 'portal' }
		});
	}
	cookies.delete(sessionCookieName(rt), { path: '/' });
	cookies.delete('idp_login', { path: '/' });
	const domain = rt.config.forwardAuth.domains[0]?.domain;
	cookies.delete(FA_COOKIE, { path: '/', ...(domain && domain.includes('.') ? { domain } : {}) });
	redirect(303, `/signed-out${apps ? `?apps=${apps}` : ''}`);
};
