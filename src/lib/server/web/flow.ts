// One engine decides what a sign-in needs next, whether it started at an app (OIDC
// interaction), at a forward-auth proxy, or at the portal itself.
import type { Runtime } from '../runtime.ts';
import type { SessionWithUser } from '../auth/sessions.ts';
import type { Level } from '../config/schema.ts';
import { levelIndex, maxLevel, type ResolvedClient, type ResolvedRule } from '../config/resolve.ts';
import {
	currentLevel,
	isFirstFactor,
	levelOptions,
	maxAgeFor,
	requirementMet,
	satisfies,
	amrOf,
	type FactorUse,
	type Requirement
} from '../auth/levels.ts';
import { enrolled, enrolmentState, type EnrolmentState } from '../auth/enrolment.ts';
import { allApps, inAllowed, type App } from '../services/directory.ts';
import { clientByOidcId } from '../oidc/provider.ts';
import { attributeValues, formatAttr } from '../services/directory.ts';
import { releasedGroups } from '../oidc/claims.ts';
import { effectiveRule, rawPathOf, ruleFor } from '../forwardauth/verify.ts';
import { claimsParamNames, SCOPE_OF_CLAIM } from '../oidc/grants.ts';
import { factorChangeNeeds } from './setup.ts';

export type Continuation =
	| { kind: 'interaction'; uid: string; details: InteractionDetails; client?: ResolvedClient }
	| { kind: 'forward-auth'; rd: string; rule: ResolvedRule }
	| { kind: 'portal'; returnTo: string; level?: Level; maxAge?: number };

export interface Target {
	/** For copy: "Signing in to Immich". */
	app?: App;
	title?: string;
	requirement: Requirement;
	/** Explicit re-authentication (prompt=login, max_age=0). */
	reauth: boolean;
	/** Re-authentication is done by any factor used at or after this time (the interaction start). */
	reauthSince?: number;
	allowedGroups?: string[];
	/** Further group checks that must all pass (forward-auth paths matched more than one way). */
	groupSets?: string[][];
}

export function appForClient(rt: Runtime, cl: ResolvedClient | undefined): App | undefined {
	return cl ? allApps(rt.config).find((a) => a.key === cl.key) : undefined;
}

export function targetOf(rt: Runtime, cont: Continuation): Target {
	const c = rt.config;
	if (cont.kind === 'interaction') {
		const cl = cont.client;
		const p = cont.details.params;
		const acr = requestedAcrs(p);
		const reqMaxAge =
			p.max_age !== undefined && p.max_age !== '' ? Number(p.max_age) * 1000 : undefined;
		// acr_values lists acceptable alternatives (OIDC Core 3.1.2.1), so the least demanding
		// one is what the app asks for; it can raise the client's level, never lower it.
		const asked = acr.sort((a, b) => levelIndex(a) - levelIndex(b))[0];
		const level = maxLevel(cl?.level ?? c.auth.defaultLevel, ...(asked ? [asked] : []));
		// max_age=0 means "re-authenticate now" (handled as reauth), not "factors 0ms old".
		const appMaxAge = reqMaxAge !== undefined && reqMaxAge > 0 ? reqMaxAge : Infinity;
		const maxAge = Math.min(cl?.maxAgeMs ?? Infinity, appMaxAge);
		const iat = (cont.details as { iat?: number }).iat;
		return {
			app: appForClient(rt, cl),
			requirement: { level, maxAge: Number.isFinite(maxAge) ? maxAge : undefined },
			reauth: (p.prompt ?? '').split(' ').includes('login') || reqMaxAge === 0,
			reauthSince: typeof iat === 'number' ? iat * 1000 : undefined,
			allowedGroups: cl?.allowedGroups
		};
	}
	if (cont.kind === 'forward-auth') {
		const r = cont.rule;
		let path = '/';
		try {
			path = rawPathOf(cont.rd);
		} catch {
			/* keep / */
		}
		const eff = effectiveRule(r, path);
		return {
			app: allApps(c).find((a) => a.key === `fa:${r.host}`),
			requirement: { level: eff.level, maxAge: r.maxAgeMs },
			reauth: false,
			allowedGroups: eff.groups,
			groupSets: eff.groupSets
		};
	}
	return { requirement: { level: cont.level ?? 'basic', maxAge: cont.maxAge }, reauth: false };
}

export interface StepUpInfo {
	level: Level;
	/** stale = the right factors, but too old ("Still you?"). */
	reason: 'level' | 'stale' | 'reauth';
	/** Nothing fresh to build on: the options are ways to start (password, passkey, email, upstream). */
	first: boolean;
	passkey: boolean;
	/** Only a passkey that verifies the user (PIN, biometrics) will do. */
	passkeyUvOnly: boolean;
	totp: boolean;
	recovery: boolean;
	password: boolean;
	email: boolean;
	/** Linked upstreams that can (re-)confirm it. */
	upstreams: string[];
	lastAt: number | null;
	maxAge?: number;
	/** The user has nothing that could reach the level: enrol inline. */
	cannotReach: boolean;
}

export interface ConsentInfo {
	firstTime: boolean;
	/** offline_access: keeps access (refresh tokens) while the person is away. */
	offline: boolean;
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

export async function stepUpInfo(
	rt: Runtime,
	s: SessionWithUser,
	req: Requirement,
	reauth: boolean,
	reauthSince?: number
): Promise<StepUpInfo> {
	const c = rt.config;
	const e = await enrolled(rt, s.user.id);
	const opts = levelOptions(c);
	const level = req.level;
	const maxAge = Math.min(maxAgeFor(c, level), req.maxAge ?? Infinity);
	const now = Date.now();
	// Would the right factors satisfy it if they were fresh? Then it's just stale.
	const everSatisfied = satisfies(s.factors, level, Infinity, opts);
	const lastAt = s.factors.length ? Math.max(...s.factors.map((f) => f.at)) : null;
	// What still counts: for a re-authentication only what was used since it began.
	const fresh = s.factors.filter((f) =>
		reauth ? reauthSince !== undefined && f.at >= reauthSince : now - f.at <= maxAge
	);
	const freshFirst = fresh.some((f) => isFirstFactor(f.m));
	const freshMs = new Set(fresh.map((f) => f.m));

	const recoveryLeft = await rt.db
		.selectFrom('recovery_codes')
		.select(rt.db.fn.countAll<number>().as('n'))
		.where('user_id', '=', s.user.id)
		.where('used_at', 'is', null)
		.executeTakeFirst();
	const hasRecovery = Number(recoveryLeft?.n ?? 0) > 0;
	const hasPassword = !!s.user.password_hash && !c.auth.passkeysOnly;
	const hasEmail = e.email;
	const links = await rt.db
		.selectFrom('upstream_links')
		.select('upstream')
		.where('user_id', '=', s.user.id)
		.execute();
	const ups = links
		.map((l) => c.upstreams.get(l.upstream))
		.filter((u): u is NonNullable<typeof u> => !!u?.client_id);
	const upAtLeast = (l: Level) =>
		ups.filter((u) => levelIndex(u.trust ?? 'basic') >= levelIndex(l)).map((u) => u.key);

	const out = {
		passkey: false,
		passkeyUvOnly: false,
		totp: false,
		recovery: false,
		password: false,
		email: false,
		upstreams: [] as string[]
	};
	let cannotReach: boolean;
	let first = false;
	if (level === 'strong') {
		// A passkey with user verification, or a security key plus another (non-recovery) factor,
		// or an upstream trusted for strong.
		const withKey = fresh.some((f) => isFirstFactor(f.m) && f.m !== 'security_key');
		// Ask for user verification unless a security key could finish it with what's fresh.
		out.passkeyUvOnly = !(e.securityKeys > 0 && withKey);
		out.passkey = e.passkeysUv > 0 || e.securityKeys > 0;
		out.upstreams = upAtLeast('strong');
		if (e.passkeysUv === 0 && e.securityKeys > 0 && !withKey) {
			// The security key needs a partner: a password (or email code / upstream) first.
			first = true;
			out.passkey = false;
			out.password = hasPassword;
			// An email code only partners a security key where email counts as a second factor.
			out.email = hasEmail && opts.emailAsSecondFactor;
			out.upstreams = [...new Set([...out.upstreams, ...ups.map((u) => u.key)])];
		}
		cannotReach =
			e.passkeysUv === 0 &&
			!(
				e.securityKeys > 0 &&
				(hasPassword || (hasEmail && opts.emailAsSecondFactor) || ups.length > 0)
			) &&
			!out.upstreams.length;
	} else if (level === 'mfa' && freshFirst) {
		// Something fresh to build on: offer the second step.
		out.passkey = e.passkeysUv + e.securityKeys > 0;
		out.totp = e.totp;
		out.recovery = hasRecovery;
		out.email = opts.emailAsSecondFactor && hasEmail && !freshMs.has('email');
		out.upstreams = upAtLeast('mfa');
		// Email as a second factor pairs with a password; a password pairs with an email code.
		out.password =
			opts.emailAsSecondFactor && hasPassword && freshMs.has('email') && !freshMs.has('password');
		cannotReach =
			!out.passkey &&
			!out.totp &&
			!out.recovery &&
			!out.email &&
			!out.password &&
			!out.upstreams.length;
	} else {
		// Nothing fresh (or basic is enough): the ways to start a sign-in.
		first = level !== 'basic';
		out.passkey = e.passkeysUv + e.securityKeys > 0;
		out.password = hasPassword;
		out.email = hasEmail;
		out.upstreams = ups.map((u) => u.key);
		const any = out.passkey || out.password || out.email || out.upstreams.length > 0;
		const second =
			e.passkeysUv > 0 ||
			e.totp ||
			hasRecovery ||
			e.securityKeys > 0 ||
			(opts.emailAsSecondFactor && hasEmail && hasPassword) ||
			upAtLeast('mfa').length > 0;
		cannotReach = level === 'basic' ? !any : !any || !second;
	}
	return {
		level,
		reason: reauth ? 'reauth' : everSatisfied ? 'stale' : 'level',
		first,
		...out,
		lastAt,
		maxAge: Number.isFinite(maxAge) ? maxAge : undefined,
		cannotReach
	};
}

/** The scopes a request really asks for: its `scope`, plus the scope behind each claim asked
 * for individually with the `claims` parameter (those are released too, so they're consented),
 * but only scopes the client is allowed (its `scopes:`). */
export function requestedScopes(
	params: Record<string, string | undefined>,
	cl?: ResolvedClient
): string[] {
	const scopes = new Set((params.scope ?? 'openid').split(' ').filter(Boolean));
	for (const name of claimsParamNames(params.claims)) {
		const sc = SCOPE_OF_CLAIM[name];
		if (sc && (!cl || cl.allowedScopes.includes(sc))) scopes.add(sc);
	}
	if (cl)
		for (const sc of [...scopes])
			if (sc !== 'openid' && !cl.allowedScopes.includes(sc)) scopes.delete(sc);
	return [...scopes];
}

export async function consentInfo(
	rt: Runtime,
	s: SessionWithUser,
	cl: ResolvedClient,
	scopes: string[],
	opts: { force?: boolean } = {}
): Promise<ConsentInfo | null> {
	const c = rt.config;
	const want = new Set(scopes);
	const attrKeys = cl.attributes;
	const values = await attributeValues(rt, s.user.id);
	const groups = want.has('groups') ? await releasedGroups(rt, s.user.id, cl) : [];
	const itemKeys = [
		...(want.has('profile') ? ['name', 'username'] : []),
		...(want.has('email') && s.user.email ? ['email'] : []),
		...(want.has('groups') ? ['groups'] : []),
		...(want.has('offline_access') ? ['offline'] : []),
		...attrKeys.filter((k) => values[k] !== null && values[k] !== undefined).map((k) => `attr:${k}`)
	];
	const prior = await rt.db
		.selectFrom('consents')
		.selectAll()
		.where('user_id', '=', s.user.id)
		.where('client_key', '=', cl.key)
		.executeTakeFirst();
	const priorClaims: string[] = prior ? JSON.parse(prior.claims) : [];
	const missing = itemKeys.filter((k) => !priorClaims.includes(k));
	if (prior && !missing.length && !opts.force) return null;
	const label = (k: string) =>
		k === 'name'
			? 'Name'
			: k === 'username'
				? 'Username'
				: k === 'email'
					? 'Email'
					: k === 'groups'
						? 'Groups'
						: k === 'offline'
							? 'Stay connected'
							: (c.attributes.get(k.slice(5))?.label ?? k.slice(5));
	const valueOf = (k: string) =>
		k === 'name'
			? s.user.name
			: k === 'username'
				? `@${s.user.username}`
				: k === 'email'
					? (s.user.email ?? '')
					: k === 'groups'
						? groups.join(', ')
						: k === 'offline'
							? 'Keeps access while you’re away'
							: formatAttr(c, k.slice(5), values[k.slice(5)]);
	let host: string | null;
	try {
		host = cl.url ? new URL(cl.url).host : null;
	} catch {
		host = null;
	}
	return {
		firstTime: !prior || !!opts.force,
		offline: want.has('offline_access'),
		host,
		name: s.user.name,
		username: s.user.username,
		email: want.has('email') ? s.user.email : null,
		emailVerified: !!s.user.email_verified,
		groups,
		attributes: attrKeys
			.filter((k) => values[k] !== null && values[k] !== undefined)
			.map((k) => ({
				key: k,
				label: c.attributes.get(k)?.label ?? k,
				value: formatAttr(c, k, values[k])
			})),
		alreadyShared: itemKeys
			.filter((k) => priorClaims.includes(k))
			.map((k) => (k === 'groups' ? groups.join(', ') : label(k).toLowerCase())),
		newItems: missing
			.filter(() => !!prior)
			.map((k) => ({ key: k, label: label(k), value: valueOf(k) })),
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
	// The app asked for a particular account (id_token_hint) and this is someone else.
	if (cont.kind === 'interaction') {
		const sub = await hintedSub(rt, cont.details.params);
		if (sub && sub !== s.user.id) return { kind: 'signin' };
	}

	// Upstream group resync before anything else, when it's due.
	if (s.session.upstream) {
		const up = c.upstreams.get(s.session.upstream);
		if (up?.resyncAfterMs && Date.now() - (s.session.upstream_synced_at ?? 0) > up.resyncAfterMs)
			return { kind: 'resync', upstream: up.key };
	}

	if (target.allowedGroups && !inAllowed(target.allowedGroups, groups)) return { kind: 'noaccess' };
	if (target.groupSets && !target.groupSets.every((set) => inAllowed(set, groups)))
		return { kind: 'noaccess' };

	const enrol = await enrolmentState(rt, s.user);
	// Start (or stop) the grace clock when the requirement changed without a factor or group
	// change (e.g. config raised an app's level): otherwise it never runs out.
	if (enrol.needed && !s.user.enrol_required_since) {
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: enrol.since })
			.where('id', '=', s.user.id)
			.where('enrol_required_since', 'is', null)
			.execute();
		s.user.enrol_required_since = enrol.since;
	} else if (!enrol.needed && (s.user.enrol_required_since || s.user.grace_until)) {
		// Clearing the clock clears an extension too, or a later requirement would start with
		// a stale grace_until.
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: null, grace_until: null })
			.where('id', '=', s.user.id)
			.execute();
		s.user.enrol_required_since = null;
		s.user.grace_until = null;
	}

	// A re-authentication is done once any factor was used since the interaction began.
	const reauthDone =
		!!opts.reauthDone ||
		(target.reauthSince !== undefined && s.factors.some((f) => f.at >= target.reauthSince!));
	const reauth = target.reauth && !reauthDone;
	const targetUnmet = reauth || !requirementMet(c, s.factors, target.requirement);

	// Enrolling needs a fresh sign-in (setup.ts): ask for that first rather than showing a
	// set-up step whose button would then refuse.
	const freshFirst = async (): Promise<Step | null> => {
		const need = await factorChangeNeeds(rt, s);
		if (!need) return null;
		const req = { level: need, maxAge: c.admin.sudoWindowMs };
		return { kind: 'stepup', info: await stepUpInfo(rt, s, req, false) };
	};

	const skipped = s.session.enrol_skipped_at !== null;
	// When the app being opened itself demands more than the session has, go straight to that
	// (its own step-up or set-up) instead of the generic "set this up" nudge first.
	if (enrol.needed && (enrol.mandatory || !skipped) && !targetUnmet) {
		// Name the app being opened when it is (one of) the reason(s).
		const because =
			target.app && levelIndex(target.requirement.level) >= levelIndex(enrol.required)
				? target.app
				: enrol.because;
		const fresh = await freshFirst();
		if (fresh) {
			// Only a mandatory set-up insists; the optional nudge waits for a fresh sign-in.
			if (enrol.mandatory) return fresh;
		} else return { kind: 'enrol', state: { ...enrol, because }, forTarget: false };
	}

	if (targetUnmet) {
		const info = await stepUpInfo(rt, s, target.requirement, reauth, target.reauthSince);
		if (info.cannotReach) {
			const fresh = await freshFirst();
			if (fresh) return fresh;
			return {
				kind: 'enrol',
				state: {
					...enrol,
					required: target.requirement.level,
					because: target.app ?? enrol.because,
					needed: true,
					mandatory: true
				},
				forTarget: true
			};
		}
		return { kind: 'stepup', info };
	}

	if (cont.kind === 'interaction' && cont.client?.consent) {
		const force = (cont.details.params.prompt ?? '').split(' ').includes('consent');
		const info = await consentInfo(
			rt,
			s,
			cont.client,
			requestedScopes(cont.details.params, cont.client),
			{
				force
			}
		);
		if (info) return { kind: 'consent', info };
	}
	return { kind: 'done' };
}

const LEVELS: Level[] = ['basic', 'mfa', 'strong'];

/** acr values an essential `claims.id_token.acr` request demands, or null. */
export function essentialAcrs(params: Record<string, unknown>): Level[] | null {
	const raw = params.claims;
	if (!raw) return null;
	try {
		const p = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
			id_token?: { acr?: { essential?: boolean; value?: unknown; values?: unknown } | null };
		};
		const a = p?.id_token?.acr;
		if (!a?.essential) return null;
		const vals = [...(Array.isArray(a.values) ? a.values : []), a.value].filter(
			(x): x is Level => typeof x === 'string' && LEVELS.includes(x as Level)
		);
		return vals.length ? vals : null;
	} catch {
		return null;
	}
}

/** The acr values the app asked for: essential ones first, else acr_values. */
export function requestedAcrs(params: Record<string, unknown>): Level[] {
	const ess = essentialAcrs(params);
	if (ess) return ess;
	return String(params.acr_values ?? '')
		.split(' ')
		.filter((x): x is Level => LEVELS.includes(x as Level));
}

/**
 * acr and amr for the result. When the app demanded particular acr values (essential acr
 * claim), report the highest one the session satisfies (an app asking for `mfa` gets `mfa` from a strong
 * sign-in): oidc-provider refuses an essential acr outside the requested values, which
 * would send the person round the sign-in again.
 */
export function acrAmr(rt: Runtime, factors: FactorUse[], params?: Record<string, unknown>) {
	const level = currentLevel(rt.config, factors);
	const asked = (params && essentialAcrs(params)) || [];
	let acr: Level = level ?? 'basic';
	if (asked.length && level) {
		const ok = asked
			.filter((a) => levelIndex(a) <= levelIndex(level))
			.sort((a, b) => levelIndex(b) - levelIndex(a));
		if (ok.length) acr = ok[0];
	}
	return { acr, amr: amrOf(factors, level) };
}

/**
 * The account an RP's id_token_hint names (`sub`), when it is a token we signed. A sign-in
 * for anyone else would only come back round, so the flow asks for that account instead.
 */
export async function hintedSub(
	rt: Runtime,
	params: Record<string, unknown>
): Promise<string | null> {
	const hint = params.id_token_hint;
	if (typeof hint !== 'string' || !hint) return null;
	const { verifyOwnJwt } = await import('../oidc/provider.ts');
	const payload = await verifyOwnJwt(rt, hint);
	return typeof payload?.sub === 'string' ? payload.sub : null;
}

export function continuationFor(
	rt: Runtime,
	interaction: App.Locals['interaction']
): Continuation | null {
	if (!interaction) return null;
	const clientId = interaction.details.params.client_id;
	return {
		kind: 'interaction',
		uid: interaction.uid,
		details: interaction.details,
		client: clientId ? clientByOidcId(rt.config, clientId) : undefined
	};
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
