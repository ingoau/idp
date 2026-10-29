// Completing a flow: hand the result to oidc-provider, set the forward-auth cookie, or
// go back to the portal page the person came from.
import { redirect, type Cookies } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import { interactionResults } from '../http.ts';
import { oidc } from '../oidc/provider.ts';
import { acrAmr, type Continuation } from './flow.ts';
import { faCookieHeader, faStartBase, faToken } from '../forwardauth/verify.ts';
import { audit } from '../services/audit.ts';
import { signins } from '../metrics.ts';

export async function saveConsent(rt: Runtime, userId: string, clientKey: string, scopes: string[], claims: string[]) {
	const now = Date.now();
	await rt.db
		.insertInto('consents')
		.values({ user_id: userId, client_key: clientKey, scopes: JSON.stringify(scopes), claims: JSON.stringify(claims), granted_at: now, updated_at: now })
		.onConflict((oc) => oc.columns(['user_id', 'client_key']).doUpdateSet({ scopes: JSON.stringify(scopes), claims: JSON.stringify(claims), updated_at: now }))
		.execute();
}

/** Throws a redirect to wherever the flow continues. */
export async function finish(rt: Runtime, s: SessionWithUser, cont: Continuation, cookies: Cookies, meta: { ip: string; userAgent: string | null }): Promise<never> {
	if (cont.kind === 'interaction') {
		const o = oidc(rt);
		const d = cont.details;
		const clientId = d.params.client_id!;
		const { acr, amr } = acrAmr(rt, s.factors);
		const grant = new o!.provider.Grant({ accountId: s.user.id, clientId });
		const scopes = (d.params.scope ?? 'openid').split(' ').filter(Boolean);
		grant.addOIDCScope(scopes.join(' '));
		const claimsParam = d.params.claims ? JSON.parse(d.params.claims) : null;
		if (claimsParam) {
			const names = [...Object.keys(claimsParam.id_token ?? {}), ...Object.keys(claimsParam.userinfo ?? {})];
			if (names.length) grant.addOIDCClaims(names);
		}
		const attrClaims = (cont.client?.attributes ?? []).map((k) => rt.config.attributes.get(k)?.claimName).filter(Boolean) as string[];
		if (attrClaims.length) grant.addOIDCClaims(attrClaims);
		const grantId = await grant.save();
		const lastAuth = s.factors.length ? Math.max(...s.factors.map((f) => f.at)) : Date.now();
		interactionResults(rt).set(cont.uid, {
			result: {
				login: { accountId: s.user.id, acr, amr, remember: !!s.session.remember, ts: Math.floor(lastAuth / 1000) },
				consent: { grantId }
			},
			expires: Date.now() + 5 * 60e3
		});
		signins.inc({ method: amr.join('+') || 'session', result: 'ok' });
		await audit(rt, {
			action: 'signin.success',
			actor: { id: s.user.id, name: s.user.name, ip: meta.ip, userAgent: meta.userAgent, via: 'sign-in' },
			target: { type: 'user', id: s.user.id, name: s.user.name },
			client: cont.client?.key ?? null,
			details: { methods: s.factors.map((f) => f.m), acr }
		});
		redirect(303, `/interaction/${cont.uid}/finish`);
	}
	if (cont.kind === 'forward-auth') {
		const host = new URL(cont.rd).hostname;
		const base = faStartBase(rt, host);
		const token = faToken(rt, s.session.id);
		const domain = rt.config.forwardAuth.domains.find((d) => host === d.domain || host.endsWith('.' + d.domain));
		await audit(rt, {
			action: 'signin.success',
			actor: { id: s.user.id, name: s.user.name, ip: meta.ip, userAgent: meta.userAgent, via: 'forward-auth' },
			target: { type: 'user', id: s.user.id, name: s.user.name },
			client: `fa:${cont.rule.host}`
		});
		if (base !== rt.config.url) {
			// Another domain: idp must set the cookie from its host under that domain.
			redirect(303, `${base}/fa/set?t=${encodeURIComponent(token)}&rd=${encodeURIComponent(cont.rd)}`, { external: true });
		}
		const d = domain?.domain ?? new URL(rt.config.url).hostname;
		const [name, value] = faCookieHeader(rt, token, d).split(';')[0].split('=');
		cookies.set(name, value, {
			path: '/',
			domain: d.includes('.') && d !== 'localhost' ? d : undefined,
			httpOnly: true,
			sameSite: 'lax',
			secure: rt.config.url.startsWith('https://'),
			maxAge: 12 * 3600,
			encode: (v) => v
		});
		redirect(303, cont.rd, { external: true });
	}
	redirect(303, cont.returnTo || '/', { external: true });
}
