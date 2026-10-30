// Completing a flow: hand the result to oidc-provider, set the forward-auth cookie, or
// go back to the portal page the person came from.
import { redirect, type Cookies } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import { interactionResults } from '../http.ts';
import { oidc } from '../oidc/provider.ts';
import { grantFor } from '../oidc/grants.ts';
import { acrAmr, nextStep, type Continuation } from './flow.ts';
import { userGroups } from '../services/directory.ts';
import {
	FA_NONCE,
	faCookieHeader,
	faHandoff,
	faStartBase,
	faToken
} from '../forwardauth/verify.ts';
import { audit } from '../services/audit.ts';
import { signins } from '../metrics.ts';

export async function saveConsent(
	rt: Runtime,
	userId: string,
	clientKey: string,
	scopes: string[],
	claims: string[]
) {
	const now = Date.now();
	await rt.db
		.insertInto('consents')
		.values({
			user_id: userId,
			client_key: clientKey,
			scopes: JSON.stringify(scopes),
			claims: JSON.stringify(claims),
			granted_at: now,
			updated_at: now
		})
		.onConflict((oc) =>
			oc.columns(['user_id', 'client_key']).doUpdateSet({
				scopes: JSON.stringify(scopes),
				claims: JSON.stringify(claims),
				updated_at: now
			})
		)
		.execute();
}

/** Where a continuation's sign-in page is (to go back to when something is still needed). */
export function flowUrl(cont: Continuation): string {
	if (cont.kind === 'interaction') return `/interaction/${cont.uid}`;
	if (cont.kind === 'forward-auth') return `/fa/start?rd=${encodeURIComponent(cont.rd)}`;
	return `/signin?return_to=${encodeURIComponent(cont.returnTo || '/')}`;
}

/**
 * Throws a redirect to wherever the flow continues. For an app or forward-auth host it checks
 * everything again first (allowed groups, level and max age, mandatory enrolment, consent), so
 * no action can hand out a code or cookie that the flow wouldn't: `consented` is only for the
 * consent action itself, after the person agreed to exactly what nextStep asked.
 */
export async function finish(
	rt: Runtime,
	s: SessionWithUser,
	cont: Continuation,
	cookies: Cookies,
	meta: { ip: string; userAgent: string | null },
	opts: { consented?: boolean; reauthDone?: boolean } = {}
): Promise<never> {
	if (cont.kind !== 'portal') {
		const step = await nextStep(rt, s, await userGroups(rt, s.user.id), cont, {
			reauthDone: opts.reauthDone
		});
		if (!(step.kind === 'done' || (step.kind === 'consent' && opts.consented)))
			redirect(303, flowUrl(cont));
	}
	if (cont.kind === 'interaction') {
		const o = oidc(rt);
		const d = cont.details;
		const clientId = d.params.client_id!;
		const { acr, amr } = acrAmr(rt, s.factors, d.params);
		const grantId = await grantFor(
			rt,
			o!.provider,
			s.user.id,
			clientId,
			cont.client,
			d.params,
			(d as { grantId?: string }).grantId
		);
		const lastAuth = s.factors.length ? Math.max(...s.factors.map((f) => f.at)) : Date.now();
		const results = interactionResults(rt);
		const now = Date.now();
		for (const [k, v] of results) if (v.expires < now) results.delete(k);
		results.set(cont.uid, {
			result: {
				login: {
					accountId: s.user.id,
					acr,
					amr,
					remember: !!s.session.remember,
					ts: Math.floor(lastAuth / 1000)
				},
				consent: { grantId }
			},
			expires: Date.now() + 5 * 60e3
		});
		signins.inc({ method: amr.join('+') || 'session', result: 'ok' });
		await audit(rt, {
			action: 'signin.success',
			actor: {
				id: s.user.id,
				name: s.user.name,
				ip: meta.ip,
				userAgent: meta.userAgent,
				via: 'sign-in'
			},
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
		const domain = rt.config.forwardAuth.domains.find(
			(d) => host === d.domain || host.endsWith('.' + d.domain)
		);
		await audit(rt, {
			action: 'signin.success',
			actor: {
				id: s.user.id,
				name: s.user.name,
				ip: meta.ip,
				userAgent: meta.userAgent,
				via: 'forward-auth'
			},
			target: { type: 'user', id: s.user.id, name: s.user.name },
			client: `fa:${cont.rule.host}`
		});
		if (base !== rt.config.url) {
			// Another domain: idp must set the cookie from its host under that domain.
			const h = faHandoff(rt, token, cont.rd, base);
			cookies.set(FA_NONCE, h.nonce, {
				path: '/fa',
				httpOnly: true,
				sameSite: 'lax',
				secure: rt.config.url.startsWith('https://'),
				maxAge: 120
			});
			redirect(303, `${base}/fa/set?c=${encodeURIComponent(h.code)}`, { external: true });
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
