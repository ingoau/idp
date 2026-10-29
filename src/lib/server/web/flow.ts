// One engine decides what a sign-in needs next, whether it started at an app (OIDC
// interaction), at a forward-auth proxy, or at the portal itself.
import type { Runtime } from '../runtime.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import type { Level } from '../config/schema.ts';
import { levelIndex, maxLevel, type ResolvedClient, type ResolvedRule } from '../config/resolve.ts';
import { currentLevel, levelOptions, maxAgeFor, requirementMet, satisfies, amrOf, type FactorUse, type Requirement } from '../auth/levels.ts';
import { enrolled, enrolmentState, type EnrolmentState } from '../auth/enrolment.ts';
import { allApps, inAllowed, type App } from '../services/directory.ts';
import { clientByOidcId } from '../oidc/provider.ts';
import { attributeValues, formatAttr } from '../services/directory.ts';
import { releasedGroups } from '../oidc/claims.ts';
import { ruleFor } from '../forwardauth/verify.ts';

export type Continuation =
	| { kind: 'interaction'; uid: string; details: InteractionDetails; client?: ResolvedClient }
	| { kind: 'forward-auth'; rd: string; rule: ResolvedRule }
	| { kind: 'portal'; returnTo: string; level?: Level };

export interface Target {
	/** For copy: "Signing in to Immich". */
	app?: App;
	title?: string;
	requirement: Requirement;
	/** Explicit re-authentication (prompt=login, max_age=0). */
	reauth: boolean;
	allowedGroups?: string[];
}

export function appForClient(rt: Runtime, cl: ResolvedClient | undefined): App | undefined {
	return cl ? allApps(rt.config).find((a) => a.key === cl.key) : undefined;
}

export function targetOf(rt: Runtime, cont: Continuation): Target {
	const c = rt.config;
	if (cont.kind === 'interaction') {
		const cl = cont.client;
		const p = cont.details.params;
		const acr = (p.acr_values ?? '').split(' ').filter((x) => ['basic', 'mfa', 'strong'].includes(x)) as Level[];
		const reqMaxAge = p.max_age !== undefined ? Number(p.max_age) * 1000 : undefined;
		// acr_values lists acceptable alternatives (OIDC Core 3.1.2.1), so the least demanding
		// one is what the app asks for; it can raise the client's level, never lower it.
		const asked = acr.sort((a, b) => levelIndex(a) - levelIndex(b))[0];
		const level = maxLevel(cl?.level ?? c.auth.defaultLevel, ...(asked ? [asked] : []));
		const maxAge = Math.min(cl?.maxAgeMs ?? Infinity, reqMaxAge ?? Infinity);
		return {
			app: appForClient(rt, cl),
			requirement: { level, maxAge: Number.isFinite(maxAge) ? maxAge : undefined },
			reauth: (p.prompt ?? '').split(' ').includes('login') || reqMaxAge === 0,
			allowedGroups: cl?.allowedGroups
		};
	}
	if (cont.kind === 'forward-auth') {
		const r = cont.rule;
		let path = '/';
		try {
			path = new URL(cont.rd).pathname;
		} catch {
			/* keep / */
		}
		const p = r.paths.find((x) => path.startsWith(x.path.replace(/\*$/, '')));
		return {
			app: allApps(c).find((a) => a.key === `fa:${r.host}`),
			requirement: { level: p?.level ?? r.level, maxAge: r.maxAgeMs },
			reauth: false,
			allowedGroups: p?.allowedGroups ?? r.allowedGroups
		};
	}
	return { requirement: { level: cont.level ?? 'basic' }, reauth: false };
}

export interface StepUpInfo {
	level: Level;
	/** stale = the right factors, but too old ("Still you?"). */
	reason: 'level' | 'stale' | 'reauth';
	passkey: boolean;
	passkeyUvOnly: boolean;
	totp: boolean;
	recovery: boolean;
	password: boolean;
	email: boolean;
	lastAt: number | null;
	maxAge?: number;
	/** The user has nothing that could reach the level: enrol inline. */
	cannotReach: boolean;
}

export interface ConsentInfo {
	firstTime: boolean;
	host: string | null;
	name: string;
	username: string;
	email: string | null;
	emailVerified: boolean;
	groups: string[];
	attributes: { key: string; label: string; value: string }[];
	alreadyShared: string[];
	newItems: { key: string; label: string; value: string }[];
	scopes: string[];
	claims: string[];
}

export type Step =
	| { kind: 'signin' }
	| { kind: 'enrol'; state: EnrolmentState; forTarget: boolean }
	| { kind: 'stepup'; info: StepUpInfo }
	| { kind: 'noaccess' }
	| { kind: 'consent'; info: ConsentInfo }
	| { kind: 'resync'; upstream: string }
	| { kind: 'done' };

export async function stepUpInfo(rt: Runtime, s: SessionWithUser, req: Requirement, reauth: boolean): Promise<StepUpInfo> {
	const c = rt.config;
	const e = await enrolled(rt, s.user.id);
	const opts = levelOptions(c);
	const level = req.level;
	const maxAge = Math.min(maxAgeFor(c, level), req.maxAge ?? Infinity);
	// Would the right factors satisfy it if they were fresh? Then it's just stale.
	const everSatisfied = satisfies(s.factors, level, Infinity, opts);
	const lastAt = s.factors.length ? Math.max(...s.factors.map((f) => f.at)) : null;
	const passkeys = e.passkeysUv + e.securityKeys;
	const cur = currentLevel(c, s.factors);
	// What can complete the level from here?
	const strong = level === 'strong';
	const totp = !strong && e.totp;
	const recoveryLeft = await rt.db
		.selectFrom('recovery_codes')
		.select(rt.db.fn.countAll<number>().as('n'))
		.where('user_id', '=', s.user.id)
		.where('used_at', 'is', null)
		.executeTakeFirst();
	const recovery = !strong && Number(recoveryLeft?.n ?? 0) > 0;
	const password = !!s.user.password_hash && !c.auth.passkeysOnly;
	// basic is reachable with a password alone (e.g. prompt=login for a password-only person).
	const cannotReach = strong
		? e.passkeysUv === 0 && !(e.securityKeys > 0)
		: level === 'basic'
			? passkeys === 0 && !password
			: passkeys === 0 && !e.totp && !recovery;
	return {
		level,
		reason: reauth ? 'reauth' : everSatisfied ? 'stale' : 'level',
		passkey: passkeys > 0,
		passkeyUvOnly: strong,
		totp: level !== 'basic' && totp,
		recovery: level !== 'basic' && recovery,
		password: password && (level === 'basic' || (cur !== null && reauth)),
		email: false,
		lastAt,
		maxAge: Number.isFinite(maxAge) ? maxAge : undefined,
		cannotReach
	};
}

export async function consentInfo(rt: Runtime, s: SessionWithUser, cl: ResolvedClient, scopes: string[]): Promise<ConsentInfo | null> {
	const c = rt.config;
	const want = new Set(scopes);
	const attrKeys = cl.attributes;
	const values = await attributeValues(rt, s.user.id);
	const groups = want.has('groups') ? await releasedGroups(rt, s.user.id, cl) : [];
	const itemKeys = [
		...(want.has('profile') ? ['name', 'username'] : []),
		...(want.has('email') && s.user.email ? ['email'] : []),
		...(want.has('groups') ? ['groups'] : []),
		...attrKeys.filter((k) => values[k] !== null && values[k] !== undefined).map((k) => `attr:${k}`)
	];
	const prior = await rt.db.selectFrom('consents').selectAll().where('user_id', '=', s.user.id).where('client_key', '=', cl.key).executeTakeFirst();
	const priorClaims: string[] = prior ? JSON.parse(prior.claims) : [];
	const missing = itemKeys.filter((k) => !priorClaims.includes(k));
	if (prior && !missing.length) return null;
	const label = (k: string) =>
		k === 'name' ? 'Name' : k === 'username' ? 'Username' : k === 'email' ? 'Email' : k === 'groups' ? 'Groups' : (c.attributes.get(k.slice(5))?.label ?? k.slice(5));
	const valueOf = (k: string) =>
		k === 'name' ? s.user.name : k === 'username' ? `@${s.user.username}` : k === 'email' ? (s.user.email ?? '') : k === 'groups' ? groups.join(', ') : formatAttr(c, k.slice(5), values[k.slice(5)]);
	let host: string | null;
	try {
		host = cl.url ? new URL(cl.url).host : null;
	} catch {
		host = null;
	}
	return {
		firstTime: !prior,
		host,
		name: s.user.name,
		username: s.user.username,
		email: want.has('email') ? s.user.email : null,
		emailVerified: !!s.user.email_verified,
		groups,
		attributes: attrKeys
			.filter((k) => values[k] !== null && values[k] !== undefined)
			.map((k) => ({ key: k, label: c.attributes.get(k)?.label ?? k, value: formatAttr(c, k, values[k]) })),
		alreadyShared: itemKeys.filter((k) => priorClaims.includes(k)).map((k) => (k === 'groups' ? groups.join(', ') : label(k).toLowerCase())),
		newItems: missing.filter(() => !!prior).map((k) => ({ key: k, label: label(k), value: valueOf(k) })),
		scopes,
		claims: itemKeys
	};
}

/** Decide the next step. Pure apart from reads. */
export async function nextStep(
	rt: Runtime,
	s: SessionWithUser | null,
	groups: string[],
	cont: Continuation,
	opts: { reauthDone?: boolean } = {}
): Promise<Step> {
	if (!s) return { kind: 'signin' };
	const c = rt.config;
	const target = targetOf(rt, cont);

	// Upstream group resync before anything else, when it's due.
	if (s.session.upstream) {
		const up = c.upstreams.get(s.session.upstream);
		if (up?.resyncAfterMs && Date.now() - (s.session.upstream_synced_at ?? 0) > up.resyncAfterMs) return { kind: 'resync', upstream: up.key };
	}

	if (target.allowedGroups && !inAllowed(target.allowedGroups, groups)) return { kind: 'noaccess' };

	const enrol = await enrolmentState(rt, s.user);
	const skipped = s.session.enrol_skipped_at !== null;
	if (enrol.needed && (enrol.mandatory || !skipped)) {
		// The step only shows when the target itself doesn't already demand more right now.
		return { kind: 'enrol', state: enrol, forTarget: false };
	}

	const reauth = target.reauth && !opts.reauthDone;
	if (reauth || !requirementMet(c, s.factors, target.requirement)) {
		const info = await stepUpInfo(rt, s, target.requirement, reauth);
		if (info.cannotReach) return { kind: 'enrol', state: { ...enrol, required: target.requirement.level, needed: true, mandatory: true }, forTarget: true };
		return { kind: 'stepup', info };
	}

	if (cont.kind === 'interaction' && cont.client?.consent) {
		const scopes = (cont.details.params.scope ?? 'openid').split(' ');
		const info = await consentInfo(rt, s, cont.client, scopes);
		if (info) return { kind: 'consent', info };
	}
	return { kind: 'done' };
}

export function acrAmr(rt: Runtime, factors: FactorUse[]) {
	const level = currentLevel(rt.config, factors);
	return { acr: level ?? 'basic', amr: amrOf(factors, level) };
}

export function continuationFor(rt: Runtime, interaction: App.Locals['interaction']): Continuation | null {
	if (!interaction) return null;
	const clientId = interaction.details.params.client_id;
	return { kind: 'interaction', uid: interaction.uid, details: interaction.details, client: clientId ? clientByOidcId(rt.config, clientId) : undefined };
}

export function faContinuation(rt: Runtime, rd: string | null): Continuation | null {
	if (!rd) return null;
	try {
		const u = new URL(rd);
		const rule = ruleFor(rt, u.hostname);
		return rule ? { kind: 'forward-auth', rd: u.href, rule } : null;
	} catch {
		return null;
	}
}

export function levelAtLeast(a: Level | null, b: Level) {
	return !!a && levelIndex(a) >= levelIndex(b);
}
