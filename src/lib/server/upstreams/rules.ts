// Pure parts of upstream sign-in: the identity we read from a provider, allow rules,
// group mappings and usernames for new accounts.
import type { ResolvedUpstream } from '../config/resolve.ts';

export interface Identity {
	/** Stable provider subject: GitHub's numeric user id, or the OIDC `sub`. */
	subject: string;
	/** GitHub login / mapped username claim, if any. */
	login: string | null;
	email: string | null;
	emailVerified: boolean;
	name: string | null;
	/** GitHub organisations (logins). */
	orgs: string[];
	/** GitHub teams as "org/team-slug". */
	teams: string[];
	/** Values of the mapped groups claim (OIDC). */
	groups: string[];
	/** Raw claims / profile, for claim mapping. */
	claims: Record<string, unknown>;
}

const lc = (s: string) => s.trim().toLowerCase();

/** Read a claim by name, allowing dotted paths ("realm_access.roles"). */
export function claim(claims: Record<string, unknown>, path: string): unknown {
	if (path in claims) return claims[path];
	let cur: unknown = claims;
	for (const part of path.split('.')) {
		if (!cur || typeof cur !== 'object') return undefined;
		cur = (cur as Record<string, unknown>)[part];
	}
	return cur;
}

export function claimStrings(v: unknown): string[] {
	if (v === null || v === undefined) return [];
	if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined).map(String);
	if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
	return [String(v)];
}

export function hasAllowRules(up: ResolvedUpstream): boolean {
	const a = up.allow;
	return (
		!!a &&
		(!!a.any ||
			!!a.email_domains?.length ||
			!!a.emails?.length ||
			!!a.orgs?.length ||
			!!a.teams?.length)
	);
}

/**
 * Whether the upstream identity may sign in. Rules are alternatives: matching any one is
 * enough. Email rules only count verified emails. With no `allow:` at all, every
 * identity passes this gate (an account still has to exist or be creatable).
 */
export function isAllowed(up: ResolvedUpstream, id: Identity): boolean {
	const a = up.allow;
	if (!hasAllowRules(up)) return true;
	if (a!.any) return true;
	const email = id.email && id.emailVerified ? lc(id.email) : null;
	if (email && a!.emails?.some((e) => lc(e) === email)) return true;
	const domain = email?.split('@')[1];
	if (domain && a!.email_domains?.some((d) => lc(d).replace(/^@/, '') === domain)) return true;
	const orgs = new Set(id.orgs.map(lc));
	if (a!.orgs?.some((o) => orgs.has(lc(o)))) return true;
	const teams = new Set(id.teams.map(lc));
	if (a!.teams?.some((t) => teams.has(lc(t)))) return true;
	return false;
}

/** Whether a brand-new account may be created: needs create_accounts and an explicit allow rule. */
export function mayCreate(up: ResolvedUpstream, id: Identity): boolean {
	return !!up.create_accounts && hasAllowRules(up) && isAllowed(up, id);
}

/** Local groups the identity maps to (only groups that exist in config). */
export function mappedGroups(
	up: ResolvedUpstream,
	id: Identity,
	known: (g: string) => boolean = () => true
): string[] {
	const orgs = new Set(id.orgs.map(lc));
	const teams = new Set(id.teams.map(lc));
	const values = new Set(id.groups);
	const out = new Set<string>();
	for (const m of up.group_sync?.map ?? []) {
		const hit =
			'team' in m
				? teams.has(lc(m.team))
				: 'org' in m
					? orgs.has(lc(m.org))
					: values.has(m.claim_value);
		if (hit && known(m.group)) out.add(m.group);
	}
	return [...out];
}

/** Whether syncing needs GitHub org/team data (and so the read:org scope). */
export function needsOrgs(up: ResolvedUpstream): boolean {
	return !!(
		up.allow?.orgs?.length ||
		up.allow?.teams?.length ||
		up.group_sync?.map?.some((m) => 'team' in m || 'org' in m)
	);
}

/** A valid username derived from an upstream login, before checking it's free. */
export function baseUsername(login: string | null, email: string | null): string {
	let u = (login ?? email?.split('@')[0] ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
	u = u
		.replace(/[^a-z0-9._-]+/g, '-')
		.replace(/^[^a-z]+/, '')
		.replace(/[-._]+$/, '');
	if (u.length < 2) u = `user${u}`;
	return u.slice(0, 32).replace(/[-._]+$/, '');
}

/** Candidates in order: mia-k, mia-k2, mia-k3, … (always within 32 characters). */
export function* usernameCandidates(base: string): Generator<string> {
	yield base;
	for (let i = 2; i < 1000; i++) {
		const suffix = String(i);
		yield base.slice(0, 32 - suffix.length) + suffix;
	}
}
