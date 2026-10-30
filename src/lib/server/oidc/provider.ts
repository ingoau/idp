// panva's oidc-provider, configured from config.d. Clients are static and their secrets
// derived; every authorization goes through our interaction so that sessions, levels,
// enrolment, access and consent are decided in one place.
import Provider, {
	interactionPolicy,
	type Configuration,
	type KoaContextWithOIDC,
	type ClientMetadata
} from 'oidc-provider';
import { compactVerify, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import type { Runtime } from '../runtime.ts';
import { levelIndex, type Config, type ResolvedClient } from '../config/resolve.ts';
import { deriveClientSecret, decrypt, encrypt, randomId, refCode, safeEqual } from '../crypto.ts';
import { adapterFactory } from './adapter.ts';
import { accountClaims } from './claims.ts';
import { recordRedirectBlock } from './redirects.ts';
import { isSilent, silentPrompt } from './silent.ts';
import { onConfigAccessChange, revokeGrantsForIds } from './backchannel.ts';
import { audit } from '../services/audit.ts';
import fs from 'node:fs';

export const OIDC_PREFIX = '/oidc';

/** Standard claims each scope releases. */
const scopeClaims: Record<string, string[]> = {
	profile: ['name', 'preferred_username', 'nickname', 'picture', 'updated_at'],
	email: ['email', 'email_verified'],
	groups: ['groups']
};

// Keys -----------------------------------------------------------------------

interface StoredKey {
	jwk: JWK;
	created: number;
	retire_at?: number;
}

export async function signingKeys(rt: Runtime): Promise<StoredKey[]> {
	const row = await rt.db
		.selectFrom('kv')
		.select('value')
		.where('key', '=', 'oidc.jwks')
		.executeTakeFirst();
	let keys: StoredKey[] = row ? JSON.parse(decrypt(rt.keys, row.value)) : [];
	const now = Date.now();
	keys = keys.filter((k) => !k.retire_at || k.retire_at > now);
	if (!keys.length) keys = [await newKey()];
	await saveKeys(rt, keys);
	return keys;
}

async function newKey(): Promise<StoredKey> {
	const { privateKey } = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
	const jwk = await exportJWK(privateKey);
	jwk.kid = `${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;
	jwk.alg = 'RS256';
	jwk.use = 'sig';
	return { jwk, created: Date.now() };
}

async function saveKeys(rt: Runtime, keys: StoredKey[]) {
	const value = encrypt(rt.keys, JSON.stringify(keys));
	await rt.db
		.insertInto('kv')
		.values({ key: 'oidc.jwks', value, updated_at: Date.now() })
		.onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: Date.now() }))
		.execute();
}

/** New signing key now; the old ones stay published for two days so tokens still verify. */
export async function rotateSigningKeys(rt: Runtime) {
	const keys = await signingKeys(rt);
	const retire = Date.now() + 2 * 86400e3;
	const next = [await newKey(), ...keys.map((k) => ({ ...k, retire_at: k.retire_at ?? retire }))];
	await saveKeys(rt, next);
	await rebuildProvider(rt);
}

/** The payload of a JWT signed with one of our signing keys (any `exp` is ignored), or null. */
export async function verifyOwnJwt(
	rt: Runtime,
	jwt: string
): Promise<Record<string, unknown> | null> {
	const row = await rt.db
		.selectFrom('kv')
		.select('value')
		.where('key', '=', 'oidc.jwks')
		.executeTakeFirst();
	if (!row) return null;
	let keys: StoredKey[];
	try {
		keys = JSON.parse(decrypt(rt.keys, row.value));
	} catch {
		return null;
	}
	for (const k of keys) {
		try {
			const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...pub } = k.jwk;
			const key = await importJWK(pub, 'RS256');
			const { payload } = await compactVerify(jwt, key);
			return JSON.parse(new TextDecoder().decode(payload));
		} catch {
			/* next key */
		}
	}
	return null;
}

// Clients ----------------------------------------------------------------------

export async function clientGeneration(rt: Runtime, key: string) {
	const s = await rt.db
		.selectFrom('client_state')
		.selectAll()
		.where('client_key', '=', key)
		.executeTakeFirst();
	return {
		generation: s?.generation ?? 1,
		prev: s?.prev_valid_until && s.prev_valid_until > Date.now() ? s.prev_generation : null
	};
}

export function externalSecret(c: ResolvedClient): string | null | undefined {
	const s = c.secret;
	if (!s) return undefined;
	if ('file' in s) return fs.existsSync(s.file) ? fs.readFileSync(s.file, 'utf8').trim() : null;
	if ('env' in s) return process.env[s.env] ?? null;
	return null; // hash: compared separately
}

/** Stands in for secrets nobody may know (hashed or missing ones), so the stock compare never matches. */
const UNGUESSABLE = randomId(32);

/**
 * The secret the client authenticates with. A configured file/env secret that is missing fails
 * closed (nothing matches) rather than falling back to the derived one.
 */
export async function clientSecret(rt: Runtime, c: ResolvedClient): Promise<string> {
	const ext = externalSecret(c);
	if (ext) return ext;
	if (c.secret) {
		if (ext === null && !('hash' in c.secret))
			rt.log.error(
				{ client: c.key },
				'client secret file or env var is missing; the client cannot authenticate'
			);
		return UNGUESSABLE;
	}
	const { generation } = await clientGeneration(rt, c.key);
	return deriveClientSecret(rt.keys, c.secretId, generation, c.secretPrefix);
}

async function clientMetadata(rt: Runtime, c: ResolvedClient, id: string): Promise<ClientMetadata> {
	const md: ClientMetadata = {
		client_id: id,
		client_name: c.name,
		redirect_uris: c.redirectUris,
		post_logout_redirect_uris: c.postLogoutRedirectUris,
		response_types: ['code'],
		grant_types: ['authorization_code', 'refresh_token'],
		token_endpoint_auth_method: c.tokenAuthMethod,
		scope: c.allowedScopes.join(' '),
		// Native only when every redirect is a custom scheme or loopback (mobile/desktop apps).
		application_type:
			c.redirectUris.length &&
			c.redirectUris.every(
				(u) => !/^https?:/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(u)
			)
				? 'native'
				: 'web',
		'idp:key': c.key
	};
	if (c.tokenAuthMethod !== 'none') md.client_secret = await clientSecret(rt, c);
	if (c.backchannelLogoutUri) {
		md.backchannel_logout_uri = c.backchannelLogoutUri;
		md.backchannel_logout_session_required = true;
	}
	return md;
}

export function clientByOidcId(c: Config, id: string): ResolvedClient | undefined {
	for (const cl of c.clients.values()) if (cl.type === 'oidc' && cl.ids.includes(id)) return cl;
	return undefined;
}

// Provider ---------------------------------------------------------------------

export interface OidcState {
	provider: Provider;
	callback: ReturnType<Provider['callback']>;
	builtFor: Config;
}

export function oidc(rt: Runtime): OidcState | undefined {
	return rt.state.get('oidc') as OidcState | undefined;
}

export async function rebuildProvider(rt: Runtime) {
	const provider = await buildProvider(rt, rt.config);
	rt.state.set('oidc', {
		provider,
		callback: provider.callback(),
		builtFor: rt.config
	} satisfies OidcState);
}

async function buildProvider(rt: Runtime, c: Config): Promise<Provider> {
	const keys = await signingKeys(rt);
	const clients: ClientMetadata[] = [];
	for (const cl of c.clients.values()) {
		if (cl.type !== 'oidc') continue;
		for (const id of cl.ids) clients.push(await clientMetadata(rt, cl, id));
	}
	const attrClaims = [...c.attributes.values()].map((a) => a.claimName);

	const findAccount: NonNullable<Configuration['findAccount']> = async (ctx, sub, token) => {
		const user = await rt.db
			.selectFrom('users')
			.selectAll()
			.where('id', '=', sub)
			.executeTakeFirst();
		if (!user || user.disabled_at) return undefined;
		// Using a token (refresh, code exchange, userinfo) re-checks access: someone who lost it
		// through a group change or a config change gets invalid_grant, and their grants go.
		if (token && (ctx.oidc.route === 'token' || ctx.oidc.route === 'userinfo')) {
			const cid = (token as { clientId?: string }).clientId ?? ctx.oidc.client?.clientId;
			const cl = cid ? clientByOidcId(rt.config, cid) : undefined;
			if (!cl || !(await canOpen(rt, sub, cl))) {
				if (cl)
					void revokeGrantsForIds(rt, sub, cl.ids).catch((e) =>
						rt.log.error({ err: e }, 'revoking grants failed')
					);
				return undefined;
			}
			// A refresh keeps the sign-in it came from: once the app needs a higher level than
			// that sign-in had (config raised it), or its max age ran out, the app must send the
			// person through a sign-in again.
			if (!refreshStillGood(cl, token)) return undefined;
		}
		return {
			accountId: sub,
			claims: async (_use, scope, claims, rejected) => {
				const clientId = ctx.oidc.client?.clientId;
				const client = clientId ? clientByOidcId(rt.config, clientId) : undefined;
				// Claims asked for individually (claims parameter) come from their scope's set;
				// oidc-provider then releases only what was granted and requested.
				// Only scopes the client may have: the claims parameter can't get around `scopes:`.
				const allowed = (sc: string) => !!client && client.allowedScopes.includes(sc);
				const scopes = new Set(scope.split(' ').filter((sc) => sc === 'openid' || allowed(sc)));
				for (const name of Object.keys(claims ?? {}))
					for (const [sc, names] of Object.entries(scopeClaims))
						if (names.includes(name) && allowed(sc)) scopes.add(sc);
				return (await accountClaims(rt, user, client, scopes, rejected)) as { sub: string };
			}
		};
	};

	const https = c.url.startsWith('https://');
	const policy = interactionPolicy.base();
	const login = policy.get('login')!;
	// Always come through our interaction unless it just finished. prompt=none is decided
	// without UI by the silent prompt, which runs first.
	login.checks.add(
		new interactionPolicy.Check(
			'idp_evaluate',
			'idp evaluates every sign-in',
			(ctx: KoaContextWithOIDC) =>
				ctx.oidc.result?.login || isSilent(ctx)
					? interactionPolicy.Check.NO_NEED_TO_PROMPT
					: interactionPolicy.Check.REQUEST_PROMPT
		),
		0
	);
	policy.unshift(silentPrompt(rt, findAccount));

	const configuration: Configuration = {
		clients,
		adapter: adapterFactory(rt),
		jwks: {
			keys: keys.map((k) => k.jwk) as Configuration['jwks'] extends { keys: infer K } ? K : never
		},
		// OIDC Core 3.1.2.1: the authorization endpoint MUST accept POST, and oidc-provider only
		// allows that when its session cookie is SameSite=None, which needs https. Our own
		// session cookie (what actually decides a sign-in) stays Lax either way.
		enableHttpPostMethods: https,
		cookies: {
			keys: [rt.keys.cookies.toString('base64url')],
			long: { signed: true, sameSite: https ? 'none' : 'lax' },
			short: { signed: true, sameSite: 'lax' },
			names: {
				session: '_idp_oidc_session',
				interaction: '_idp_interaction',
				resume: '_idp_resume'
			}
		},
		routes: {
			authorization: `${OIDC_PREFIX}/auth`,
			token: `${OIDC_PREFIX}/token`,
			userinfo: `${OIDC_PREFIX}/me`,
			jwks: `${OIDC_PREFIX}/jwks`,
			end_session: `${OIDC_PREFIX}/logout`,
			revocation: `${OIDC_PREFIX}/token/revoke`,
			introspection: `${OIDC_PREFIX}/token/introspect`,
			pushed_authorization_request: `${OIDC_PREFIX}/par`,
			code_verification: `${OIDC_PREFIX}/device`,
			device_authorization: `${OIDC_PREFIX}/device/auth`,
			backchannel_authentication: `${OIDC_PREFIX}/backchannel`,
			challenge: `${OIDC_PREFIX}/challenge`
		},
		pkce: { required: (_ctx, client) => client.clientAuthMethod === 'none' },
		scopes: ['openid', 'profile', 'email', 'groups', 'offline_access'],
		claims: {
			// Standalone claims (null = not tied to a scope), as in oidc-provider's defaults.
			acr: null,
			amr: null,
			auth_time: null,
			sid: null,
			iss: null,
			openid: ['sub', 'acr', 'amr', 'auth_time', 'sid', ...attrClaims],
			...scopeClaims
		},
		acrValues: ['basic', 'mfa', 'strong'],
		// oidc-provider refuses outgoing requests to private/special-use IPs (SSRF protection for
		// dynamically registered clients). Our clients come from config only, and back-channel logout
		// URIs are almost always on the LAN or a Docker network, so drop that dispatcher.
		fetch: (url, options) => {
			delete (options as { dispatcher?: unknown }).dispatcher;
			return fetch(url, options);
		},
		features: {
			devInteractions: { enabled: false },
			rpInitiatedLogout: {
				enabled: true,
				logoutSource: async (ctx, form) => {
					const yes = form.replace(
						'</form>',
						'<input type="hidden" name="logout" value="yes"></form>'
					);
					// An app that proves which sign-in it is ending (id_token_hint) skips the question:
					// its own sign-out button already asked. Anything else could be a stray link from
					// another site, so ask first (RP-Initiated Logout 1.0 section 2).
					// Only when the hint is for the account signed in here (and this very session, when
					// it names one): anyone's old id_token must not sign someone else out.
					if (await hintMatchesSession(rt, ctx)) {
						ctx.body = `<!doctype html><html><head><title>Signing out…</title></head><body>${yes}<script>document.forms[0].submit()</script><noscript><button form="op.logoutForm" type="submit">Sign out</button></noscript></body></html>`;
						return;
					}
					ctx.body = logoutConfirmPage(rt.config.branding.name, form);
				},
				postLogoutSuccessSource: async (ctx) => {
					ctx.redirect('/signed-out');
				}
			},
			backchannelLogout: { enabled: true },
			introspection: { enabled: true },
			revocation: { enabled: true },
			userinfo: { enabled: true },
			claimsParameter: { enabled: true },
			resourceIndicators: { enabled: false }
		},
		interactions: {
			policy,
			url: (_ctx, interaction) => `/interaction/${interaction.uid}`
		},
		findAccount,
		loadExistingGrant: async (ctx) => {
			const grantId =
				ctx.oidc.result?.consent?.grantId ||
				ctx.oidc.session!.grantIdFor(ctx.oidc.client!.clientId);
			return grantId ? ctx.oidc.provider.Grant.find(grantId) : undefined;
		},
		issueRefreshToken: async (_ctx, client, code) =>
			client.grantTypeAllowed('refresh_token') &&
			(code.scopes.has('offline_access') || client.applicationType === 'native'),
		ttl: {
			AccessToken: 600,
			IdToken: 600,
			AuthorizationCode: 60,
			RefreshToken: 30 * 86400,
			Interaction: 3600,
			Session: Math.floor(c.sessions.absoluteMs / 1000),
			Grant: 365 * 86400
		},
		rotateRefreshToken: true,
		conformIdTokenClaims: false,
		enabledJWA: { idTokenSigningAlgValues: ['RS256'] },
		renderError: async (ctx, out, error) => {
			const e = error as Error & { error?: string; error_description?: string };
			const params = ctx.oidc?.params as Record<string, string> | undefined;
			const client = ctx.oidc?.client;
			if (e.error === 'invalid_redirect_uri' && client && params?.redirect_uri) {
				const ref = await recordRedirectBlock(
					rt,
					client.clientId,
					params.redirect_uri,
					ctx.get('cookie')
				);
				ctx.redirect(`/error/redirect?ref=${encodeURIComponent(ref)}`);
				return;
			}
			const ref = refCode();
			await audit(rt, {
				action: 'oidc.error',
				ref,
				client: client
					? (clientByOidcId(rt.config, client.clientId)?.key ?? client.clientId)
					: null,
				details: { error: out.error, description: out.error_description }
			});
			rt.log.warn({ ref, error: out.error, description: out.error_description }, 'oidc error');
			ctx.redirect(
				`/error?ref=${encodeURIComponent(ref)}${client ? `&client=${encodeURIComponent(client.clientId)}` : ''}`
			);
		},
		extraParams: [],
		clientBasedCORS: (_ctx, origin, client) => {
			const cl = clientByOidcId(rt.config, client.clientId);
			return (
				!!cl &&
				[cl.url, ...cl.redirectUris].some((u) => {
					try {
						return new URL(u!).origin === origin;
					} catch {
						return false;
					}
				})
			);
		}
	};

	const provider = new Provider(c.url, configuration);
	provider.proxy = true;

	// Apps like Immich register both a web callback and a mobile custom scheme on one client.
	// Our config validation already rejects relative and javascript:/data: URIs, so the
	// per-application-type checks are relaxed to allow that mix.
	const S = (
		provider.Client as unknown as {
			Schema: {
				prototype: {
					redirectUris: (
						this: { invalidate(m: string): void },
						uris?: string[],
						label?: string
					) => void;
				};
			};
		}
	).Schema.prototype;
	S.redirectUris = function (
		this: { invalidate(m: string): void; redirect_uris?: string[] },
		uris: string[] = this.redirect_uris ?? [],
		label = 'redirect_uris'
	) {
		for (const u of uris) {
			const parsed = URL.parse(u);
			if (!parsed) this.invalidate(`${label} must only contain valid uris`);
			else if (parsed.href.includes('#')) this.invalidate(`${label} must not contain fragments`);
			else if (/^(javascript|data|vbscript|file):$/.test(parsed.protocol))
				this.invalidate(`${label} must not use the ${parsed.protocol} scheme`);
		}
	};

	// Accept the previous secret generation for 24 hours after a rotation, and hashed secrets.
	const P = provider.Client.prototype as unknown as {
		compareClientSecret: (
			this: { clientId: string; clientSecret: string },
			actual: string
		) => Promise<boolean>;
	};
	const original = P.compareClientSecret;
	P.compareClientSecret = async function (actual: string) {
		if (await original.call(this, actual)) return true;
		const cl = clientByOidcId(rt.config, this.clientId);
		if (!cl) return false;
		if (cl.secret && 'hash' in cl.secret) {
			const { verifyPassword } = await import('../auth/factors.ts');
			return verifyPassword(cl.secret.hash, actual);
		}
		// File/env secrets have no previous generation.
		if (cl.secret) return false;
		const { prev } = await clientGeneration(rt, cl.key);
		return (
			prev !== null &&
			safeEqual(deriveClientSecret(rt.keys, cl.secretId, prev, cl.secretPrefix), actual)
		);
	};

	provider.on(
		'authorization.success',
		(ctx: KoaContextWithOIDC) =>
			void onAuthorized(rt, ctx).catch((e) =>
				rt.log.error({ err: e }, 'recording client login failed')
			)
	);
	provider.on('server_error', (_ctx: unknown, err: Error) =>
		rt.log.error({ err }, 'oidc server error')
	);
	return provider;
}

/** Remember which of our sessions signed into which client, for back-channel logout. */
async function onAuthorized(rt: Runtime, ctx: KoaContextWithOIDC) {
	try {
		const client = ctx.oidc.client;
		const session = ctx.oidc.session;
		if (!client || !session?.accountId) return;
		const cl = clientByOidcId(rt.config, client.clientId);
		const { sessionCookieName } = await import('../auth/sessions.ts');
		const token = ctx.cookies.get(sessionCookieName(rt));
		if (!token || !cl) return;
		const { sha256 } = await import('../crypto.ts');
		const sid = session.sidFor(client.clientId) ?? null;
		const now = Date.now();
		await rt.db
			.insertInto('client_logins')
			.values({
				session_id: sha256(token),
				client_key: cl.key,
				user_id: session.accountId,
				sid,
				oidc_session: session.uid,
				at: now
			})
			.onConflict((oc) =>
				oc
					.columns(['session_id', 'client_key'])
					.doUpdateSet({ sid, oidc_session: session.uid, at: now })
			)
			.execute();
		const issuerSeen = rt.config.url;
		await rt.db
			.updateTable('client_state')
			.set({ last_login_at: now, issuer_seen: issuerSeen, issuer_seen_at: now })
			.where('client_key', '=', cl.key)
			.execute();
	} catch (e) {
		rt.log.error({ err: e }, 'recording client login failed');
	}
}

export async function setupOidc(rt: Runtime) {
	await rebuildProvider(rt);
	rt.hooks.onConfig.push(async (_config, prev) => {
		try {
			await rebuildProvider(rt);
		} catch (e) {
			rt.log.error({ err: e }, 'rebuilding the OIDC provider failed');
		}
		if (!prev) return;
		try {
			const n = await onConfigAccessChange(rt, prev);
			if (n) rt.log.info({ users: n }, 'config change: rechecked app access');
		} catch (e) {
			rt.log.error({ err: e }, 'revoking access after a config change failed');
		}
	});
}

/** A refresh token's sign-in (acr, auth_time) still meets the client's level and max age. */
export function refreshStillGood(cl: ResolvedClient, token: unknown, now = Date.now()): boolean {
	const t = token as { kind?: string; acr?: string; amr?: string[]; authTime?: number };
	if (t?.kind !== 'RefreshToken') return true;
	// acr may be what the app asked for rather than all there was (see acrAmr); amr says more.
	const fromAcr = t.acr === 'basic' || t.acr === 'mfa' || t.acr === 'strong' ? t.acr : 'basic';
	const amr = t.amr ?? [];
	const fromAmr = amr.includes('user') ? 'strong' : amr.includes('mfa') ? 'mfa' : 'basic';
	const had = Math.max(levelIndex(fromAcr), levelIndex(fromAmr));
	if (had < levelIndex(cl.level)) return false;
	if (cl.maxAgeMs && typeof t.authTime === 'number' && now - t.authTime * 1000 > cl.maxAgeMs)
		return false;
	return true;
}

async function canOpen(rt: Runtime, userId: string, cl: ResolvedClient): Promise<boolean> {
	const { userGroups, inAllowed } = await import('../services/directory.ts');
	return inAllowed(cl.allowedGroups, await userGroups(rt, userId));
}

/** RP-initiated logout: the id_token_hint names the account (and session) signed in here. */
export async function hintMatchesSession(rt: Runtime, ctx: KoaContextWithOIDC): Promise<boolean> {
	const hint = (ctx.oidc.params as Record<string, unknown> | undefined)?.id_token_hint;
	if (typeof hint !== 'string' || !hint) return false;
	const payload = await verifyOwnJwt(rt, hint);
	const session = ctx.oidc.session;
	if (!payload || !session?.accountId || payload.sub !== session.accountId) return false;
	if (typeof payload.sid === 'string') {
		const aud = Array.isArray(payload.aud) ? payload.aud[0] : payload.aud;
		const sid = typeof aud === 'string' ? session.sidFor(aud) : undefined;
		if (sid !== payload.sid) return false;
	}
	// Our own session (what really signs people in) must be the same person too.
	const { loadSession, sessionCookieName } = await import('../auth/sessions.ts');
	const own = await loadSession(rt, ctx.cookies.get(sessionCookieName(rt)));
	return !!own && own.user.id === payload.sub;
}

export function isOidcPath(pathname: string): boolean {
	return (
		pathname.startsWith(OIDC_PREFIX + '/') ||
		pathname.startsWith('/.well-known/openid-configuration') ||
		pathname === '/.well-known/oauth-authorization-server'
	);
}

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Plain page (oidc-provider renders it, not SvelteKit) asking before an unproven sign-out. */
function logoutConfirmPage(brand: string, form: string): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign out?</title><link rel="icon" href="/favicon.svg">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fafaf7;color:#1c1c1a;font:16px/1.5 Lexend,system-ui,sans-serif}main{background:#fff;border:1px solid #e4e2dc;border-radius:16px;padding:32px;max-width:360px;width:calc(100% - 48px)}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 24px;color:#5c5a55}button,a{display:block;box-sizing:border-box;width:100%;padding:12px;border-radius:10px;font:inherit;cursor:pointer;margin-top:8px;text-align:center;text-decoration:none}.yes{background:#1c1c1a;color:#fff;border:0}.no{background:#fff;color:#1c1c1a;border:1px solid #e4e2dc}@media (prefers-color-scheme:dark){body{background:#111113;color:#ededea}main{background:#1a1a1c;border-color:#2c2c2e}p{color:#a3a29d}.yes{background:#ededea;color:#111113}.no{background:#1a1a1c;color:#ededea;border-color:#2c2c2e}}</style></head>
<body><main><h1>Sign out of ${esc(brand)}?</h1><p>An app asked to sign you out. You’ll need to sign in again to open your apps.</p>${form}<button id="logout-yes" class="yes" form="op.logoutForm" type="submit" name="logout" value="yes" autofocus>Sign out</button><a class="no" href="/">Stay signed in</a></main></body></html>`;
}
