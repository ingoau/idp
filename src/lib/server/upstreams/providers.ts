// Talking to upstream providers: GitHub (plain OAuth 2.0, plus the REST API for emails,
// orgs and teams) and any OpenID Connect provider. Both go through openid-client.
import fs from 'node:fs';
import * as oidc from 'openid-client';
import type { Runtime } from '../runtime.ts';
import type { ResolvedUpstream } from '../config/resolve.ts';
import { claim, claimStrings, needsOrgs, type Identity } from './rules.ts';

export class UpstreamError extends Error {
	/** OAuth error code from the provider (login_required, access_denied, ...). */
	code?: string;
	constructor(message: string, code?: string) {
		super(message);
		this.code = code;
	}
}

/** Errors from a prompt=none round trip that mean "the user has to click something". */
export const INTERACTION_ERRORS = new Set([
	'login_required',
	'interaction_required',
	'consent_required',
	'account_selection_required'
]);

export function clientSecret(up: ResolvedUpstream): string {
	const s = up.client_secret;
	if (!s) return '';
	if (typeof s === 'string') return s;
	if ('file' in s) {
		try {
			return fs.readFileSync(s.file, 'utf8').trim();
		} catch {
			throw new UpstreamError(`Can't read the client secret file for upstream ${up.key}`);
		}
	}
	const v = process.env[s.env];
	if (v === undefined)
		throw new UpstreamError(
			`Environment variable ${s.env} (client secret for ${up.key}) isn't set`
		);
	return v;
}

export function callbackUrl(rt: Runtime, up: ResolvedUpstream): string {
	return `${rt.config.url}/upstream/${up.key}/callback`;
}

export interface Checks {
	state: string;
	nonce: string;
	verifier: string;
}

export function newChecks(): Checks {
	return {
		state: oidc.randomState(),
		nonce: oidc.randomNonce(),
		verifier: oidc.randomPKCECodeVerifier()
	};
}

export function githubScopes(up: ResolvedUpstream): string[] {
	if (up.scopes?.length) return up.scopes;
	return ['read:user', 'user:email', ...(needsOrgs(up) ? ['read:org'] : [])];
}

function oidcScopes(up: ResolvedUpstream): string[] {
	return up.scopes?.length ? up.scopes : ['openid', 'profile', 'email'];
}

// OIDC discovery is cached per upstream (issuer + client id), retried after failures.
function discoveryCache(rt: Runtime) {
	return rt.feature(
		'upstream-oidc',
		() => new Map<string, { at: number; config: Promise<oidc.Configuration> }>()
	);
}

export function oidcConfig(rt: Runtime, up: ResolvedUpstream): Promise<oidc.Configuration> {
	const cache = discoveryCache(rt);
	const key = `${up.key}|${up.issuer}|${up.client_id}`;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < 3600e3) return hit.config;
	const issuer = new URL(up.issuer!);
	const insecure = issuer.protocol === 'http:';
	const config = oidc
		.discovery(
			issuer,
			up.client_id!,
			undefined,
			oidc.ClientSecretBasic(clientSecret(up)),
			insecure ? { execute: [oidc.allowInsecureRequests] } : undefined
		)
		.catch((e) => {
			cache.delete(key);
			throw new UpstreamError(
				`Couldn't reach ${up.displayName} (${up.issuer}): ${e instanceof Error ? e.message : e}`
			);
		});
	cache.set(key, { at: Date.now(), config });
	return config;
}

/** Where to send the browser. */
export async function authorizationUrl(
	rt: Runtime,
	up: ResolvedUpstream,
	checks: Checks,
	opts: { silent?: boolean } = {}
): Promise<URL> {
	if (up.type === 'github')
		return oidc.buildAuthorizationUrl(githubConfig(up), {
			// Normalised like the redirect_uri the token request derives from the callback URL.
			redirect_uri: new URL(callbackUrl(rt, up)).href,
			scope: githubScopes(up).join(' '),
			state: checks.state,
			allow_signup: 'false'
		});
	const config = await oidcConfig(rt, up);
	const params: Record<string, string> = {
		redirect_uri: callbackUrl(rt, up),
		scope: oidcScopes(up).join(' '),
		state: checks.state,
		nonce: checks.nonce,
		code_challenge: await oidc.calculatePKCECodeChallenge(checks.verifier),
		code_challenge_method: 'S256'
	};
	if (opts.silent) params.prompt = 'none';
	return oidc.buildAuthorizationUrl(config, params);
}

/** Exchange the callback for an identity. `url` is the full callback URL as received. */
export async function exchange(
	rt: Runtime,
	up: ResolvedUpstream,
	url: URL,
	checks: Checks
): Promise<Identity> {
	const err = url.searchParams.get('error');
	if (err) throw new UpstreamError(url.searchParams.get('error_description') ?? err, err);
	if (url.searchParams.get('state') !== checks.state)
		throw new UpstreamError('State mismatch', 'invalid_state');
	// Behind a proxy the request URL may differ from the registered redirect URI.
	const received = new URL(callbackUrl(rt, up) + url.search);
	return up.type === 'github'
		? githubIdentity(up, received, checks)
		: oidcIdentity(rt, up, received, checks);
}

// GitHub -------------------------------------------------------------------------

const GH_API = 'https://api.github.com';

// GitHub isn't an OpenID Connect provider (no discovery, no ID token): its OAuth endpoints are fixed.
const GH_OAUTH: oidc.ServerMetadata = {
	issuer: 'https://github.com/login/oauth',
	authorization_endpoint: 'https://github.com/login/oauth/authorize',
	token_endpoint: 'https://github.com/login/oauth/access_token'
};

function githubConfig(up: ResolvedUpstream): oidc.Configuration {
	return new oidc.Configuration(
		GH_OAUTH,
		up.client_id!,
		undefined,
		oidc.ClientSecretPost(clientSecret(up))
	);
}

async function gh<T>(token: string, path: string): Promise<T> {
	const res = await fetch(GH_API + path, {
		headers: {
			authorization: `Bearer ${token}`,
			accept: 'application/vnd.github+json',
			'user-agent': 'idp',
			'x-github-api-version': '2022-11-28'
		},
		signal: AbortSignal.timeout(10_000)
	});
	if (!res.ok) throw new UpstreamError(`GitHub API ${path} answered ${res.status}`);
	return (await res.json()) as T;
}

async function ghAll<T>(token: string, path: string): Promise<T[]> {
	const out: T[] = [];
	for (let page = 1; page <= 10; page++) {
		const batch = await gh<T[]>(
			token,
			`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`
		);
		out.push(...batch);
		if (batch.length < 100) break;
	}
	return out;
}

interface GhUser {
	id: number;
	login: string;
	name: string | null;
	email: string | null;
	[k: string]: unknown;
}

async function githubIdentity(up: ResolvedUpstream, url: URL, checks: Checks): Promise<Identity> {
	if (!url.searchParams.get('code'))
		throw new UpstreamError('No code in the callback', 'invalid_request');
	let token: string;
	try {
		// `url` is the registered callback URL plus the received query, so it gives the redirect_uri.
		token = (
			await oidc.authorizationCodeGrant(githubConfig(up), url, { expectedState: checks.state })
		).access_token;
	} catch (e) {
		// GitHub reports token errors with HTTP 200 and an `error` body; openid-client keeps that body
		// two causes down (ClientError → OperationProcessingError → { body }).
		const body = ((e as { cause?: { cause?: { body?: unknown } } }).cause?.cause?.body ?? {}) as {
			error?: unknown;
			error_description?: unknown;
		};
		const reason =
			typeof body.error === 'string'
				? String(body.error_description ?? body.error)
				: e instanceof Error
					? e.message
					: String(e);
		throw new UpstreamError(`GitHub didn't accept the code: ${reason}`, 'invalid_grant');
	}
	return githubIdentityFromToken(up, token);
}

export async function githubIdentityFromToken(
	up: ResolvedUpstream,
	token: string
): Promise<Identity> {
	const user = await gh<GhUser>(token, '/user');
	let email: string | null = null;
	let verified = false;
	try {
		const emails = await gh<{ email: string; primary: boolean; verified: boolean }[]>(
			token,
			'/user/emails'
		);
		const primary = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
		if (primary) {
			email = primary.email;
			verified = true;
		}
	} catch {
		// No user:email scope: fall back to the public email, unverified.
		email = user.email;
	}
	let orgs: string[] = [];
	let teams: string[] = [];
	if (needsOrgs(up)) {
		orgs = (await ghAll<{ login: string }>(token, '/user/orgs')).map((o) => o.login);
		teams = (
			await ghAll<{ slug: string; organization: { login: string } }>(token, '/user/teams')
		).map((t) => `${t.organization.login}/${t.slug}`);
		// Team membership implies org membership even when the org hides it.
		for (const t of teams) {
			const o = t.split('/')[0];
			if (!orgs.some((x) => x.toLowerCase() === o.toLowerCase())) orgs.push(o);
		}
	}
	const claims: Record<string, unknown> = { ...user, email, email_verified: verified };
	return mapClaims(up, claims, {
		subject: String(user.id),
		orgs,
		teams,
		defaults: { username: 'login', email: 'email', name: 'name' }
	});
}

// OIDC ---------------------------------------------------------------------------

async function oidcIdentity(
	rt: Runtime,
	up: ResolvedUpstream,
	url: URL,
	checks: Checks
): Promise<Identity> {
	const config = await oidcConfig(rt, up);
	let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
	try {
		tokens = await oidc.authorizationCodeGrant(config, url, {
			pkceCodeVerifier: checks.verifier,
			expectedState: checks.state,
			expectedNonce: checks.nonce,
			idTokenExpected: true
		});
	} catch (e) {
		const code = (e as { error?: string }).error;
		throw new UpstreamError(
			`${up.displayName} sign-in failed: ${e instanceof Error ? e.message : e}`,
			code ?? 'invalid_grant'
		);
	}
	const idClaims = (tokens.claims() ?? {}) as Record<string, unknown>;
	let info: Record<string, unknown> = {};
	try {
		if (config.serverMetadata().userinfo_endpoint)
			info = (await oidc.fetchUserInfo(
				config,
				tokens.access_token,
				String(idClaims.sub)
			)) as Record<string, unknown>;
	} catch (e) {
		rt.log.warn({ err: e, upstream: up.key }, 'upstream userinfo failed; using ID token claims');
	}
	const claims = { ...idClaims, ...info };
	return mapClaims(up, claims, {
		subject: String(idClaims.sub),
		orgs: [],
		teams: [],
		defaults: { username: 'preferred_username', email: 'email', name: 'name' }
	});
}

export function mapClaims(
	up: ResolvedUpstream,
	claims: Record<string, unknown>,
	base: {
		subject: string;
		orgs: string[];
		teams: string[];
		defaults: { username: string; email: string; name: string };
	}
): Identity {
	const m = up.claims ?? {};
	const str = (v: unknown) =>
		typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null;
	const emailKey = m.email ?? base.defaults.email;
	const email = str(claim(claims, emailKey));
	return {
		subject: base.subject,
		login: str(claim(claims, m.username ?? base.defaults.username)),
		email,
		// email_verified speaks about the `email` claim only: an address mapped from another
		// claim is never treated as verified.
		emailVerified: !!email && emailKey === 'email' && claims.email_verified === true,
		name: str(claim(claims, m.name ?? base.defaults.name)),
		orgs: base.orgs,
		teams: base.teams,
		groups: claimStrings(claim(claims, m.groups ?? 'groups')),
		claims
	};
}
