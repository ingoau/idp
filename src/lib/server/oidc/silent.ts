// prompt=none: decide without showing anything. Every other authorization request goes
// through our interaction, but a silent one must either succeed straight away from the idp
// session or come back to the app with login_required / consent_required /
// interaction_required (OpenID Connect Core 3.1.2.6).
import { interactionPolicy, type Configuration, type KoaContextWithOIDC } from 'oidc-provider';
import type { Runtime } from '../runtime.ts';
import { clientByOidcId } from './provider.ts';
import { grantFor } from './grants.ts';
import { audit } from '../services/audit.ts';

type FindAccount = NonNullable<Configuration['findAccount']>;
type Outcome = 'skip' | 'ok' | 'login' | 'consent' | 'interaction';

const outcomes = new WeakMap<object, Promise<Outcome>>();

export function isSilent(ctx: KoaContextWithOIDC): boolean {
	return !ctx.oidc.result && ctx.oidc.prompts.has('none');
}

/** Evaluated once per request; on success the oidc-provider session and grant are set up. */
function outcome(rt: Runtime, ctx: KoaContextWithOIDC, findAccount: FindAccount): Promise<Outcome> {
	let p = outcomes.get(ctx);
	if (!p) {
		p = evaluate(rt, ctx, findAccount);
		outcomes.set(ctx, p);
	}
	return p;
}

async function evaluate(
	rt: Runtime,
	ctx: KoaContextWithOIDC,
	findAccount: FindAccount
): Promise<Outcome> {
	if (!isSilent(ctx)) return 'skip';
	const { loadSession, sessionCookieName } = await import('../auth/sessions.ts');
	const { userGroups } = await import('../services/directory.ts');
	const { nextStep, acrAmr } = await import('../web/flow.ts');
	const s = await loadSession(rt, ctx.cookies.get(sessionCookieName(rt)));
	if (!s) return 'login';
	const client = ctx.oidc.client!;
	const cl = clientByOidcId(rt.config, client.clientId);
	const params = (
		ctx.oidc.params as unknown as { toPlainObject(): Record<string, string> }
	).toPlainObject();
	const step = await nextStep(rt, s, await userGroups(rt, s.user.id), {
		kind: 'interaction',
		uid: '',
		details: { params } as unknown as InteractionDetails,
		client: cl
	});
	if (step.kind === 'signin' || step.kind === 'stepup') return 'login';
	if (step.kind === 'consent') return 'consent';
	if (step.kind !== 'done') return 'interaction';

	// Signed in and nothing to ask: log the oidc-provider session in as this person.
	const session = ctx.oidc.session!;
	const { acr, amr } = acrAmr(rt, s.factors, params);
	const lastAuth = s.factors.length ? Math.max(...s.factors.map((f) => f.at)) : Date.now();
	if (session.accountId !== s.user.id) session.authorizations = {};
	session.loginAccount({
		accountId: s.user.id,
		acr,
		amr,
		loginTs: Math.floor(lastAuth / 1000),
		transient: !s.session.remember
	});
	const account = await findAccount(ctx, s.user.id);
	if (!account) return 'login';
	ctx.oidc.entity('Account', account);
	const grantId = await grantFor(
		rt,
		ctx.oidc.provider,
		s.user.id,
		client.clientId,
		cl,
		params,
		session.grantIdFor(client.clientId)
	);
	session.ensureClientContainer(client.clientId);
	session.grantIdFor(client.clientId, grantId);
	ctx.oidc.entity('Grant', await ctx.oidc.provider.Grant.find(grantId));
	await audit(rt, {
		action: 'signin.success',
		actor: {
			id: s.user.id,
			name: s.user.name,
			ip: ctx.get('x-idp-client-ip') || ctx.ip,
			userAgent: ctx.get('user-agent') || null,
			via: 'sign-in'
		},
		target: { type: 'user', id: s.user.id, name: s.user.name },
		client: cl?.key ?? null,
		details: { methods: s.factors.map((f) => f.m), acr, prompt: 'none' }
	});
	return 'ok';
}

/** Runs before oidc-provider's own login/consent prompts. */
export function silentPrompt(rt: Runtime, findAccount: FindAccount) {
	const { Prompt, Check } = interactionPolicy;
	const check = (want: Outcome) => async (ctx: KoaContextWithOIDC) =>
		(await outcome(rt, ctx, findAccount)) === want ? Check.REQUEST_PROMPT : Check.NO_NEED_TO_PROMPT;
	return new Prompt(
		{ name: 'idp_silent', requestable: false },
		new Check('idp_login', 'End-User authentication is required', 'login_required', check('login')),
		new Check('idp_consent', 'End-User consent is required', 'consent_required', check('consent')),
		new Check(
			'idp_interaction',
			'End-User interaction is required',
			'interaction_required',
			check('interaction')
		)
	);
}
