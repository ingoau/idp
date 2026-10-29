// panva's oidc-provider, configured from config.d. Clients are static and their secrets
// derived; every authorization goes through our interaction so that sessions, levels,
// enrolment, access and consent are decided in one place.
import Provider, { interactionPolicy, type Configuration, type KoaContextWithOIDC, type ClientMetadata } from 'oidc-provider';
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import type { Runtime } from '../runtime.ts';
import type { Config, ResolvedClient } from '../config/resolve.ts';
import { deriveClientSecret, decrypt, encrypt, refCode } from '../crypto.ts';
import { adapterFactory } from './adapter.ts';
import { accountClaims } from './claims.ts';
import { recordRedirectBlock } from './redirects.ts';
import { audit } from '../services/audit.ts';
import fs from 'node:fs';

export const OIDC_PREFIX = '/oidc';

// Keys -----------------------------------------------------------------------

interface StoredKey {
	jwk: JWK;
	created: number;
	retire_at?: number;
}

export async function signingKeys(rt: Runtime): Promise<StoredKey[]> {
	const row = await rt.db.selectFrom('kv').select('value').where('key', '=', 'oidc.jwks').executeTakeFirst();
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

// Clients ----------------------------------------------------------------------

export async function clientGeneration(rt: Runtime, key: string) {
	const s = await rt.db.selectFrom('client_state').selectAll().where('client_key', '=', key).executeTakeFirst();
	return { generation: s?.generation ?? 1, prev: s?.prev_valid_until && s.prev_valid_until > Date.now() ? s.prev_generation : null };
}

export function externalSecret(c: ResolvedClient): string | null | undefined {
	const s = c.secret;
	if (!s) return undefined;
	if ('file' in s) return fs.existsSync(s.file) ? fs.readFileSync(s.file, 'utf8').trim() : null;
	if ('env' in s) return process.env[s.env] ?? null;
	return null; // hash: compared separately
}

export async function clientSecret(rt: Runtime, c: ResolvedClient): Promise<string> {
	const ext = externalSecret(c);
	if (ext) return ext;
	const { generation } = await clientGeneration(rt, c.key);
	return deriveClientSecret(rt.keys, c.id, generation, c.secretPrefix);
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
		// Native only when every redirect is a custom scheme or loopback (mobile/desktop apps).
		application_type: c.redirectUris.length && c.redirectUris.every((u) => !/^https?:/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(u)) ? 'native' : 'web',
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
	rt.state.set('oidc', { provider, callback: provider.callback(), builtFor: rt.config } satisfies OidcState);
}

async function buildProvider(rt: Runtime, c: Config): Promise<Provider> {
	const keys = await signingKeys(rt);
	const clients: ClientMetadata[] = [];
	for (const cl of c.clients.values()) {
		if (cl.type !== 'oidc') continue;
		for (const id of cl.ids) clients.push(await clientMetadata(rt, cl, id));
	}
	const attrClaims = [...c.attributes.values()].map((a) => a.claimName);

	const policy = interactionPolicy.base();
	const login = policy.get('login')!;
	// Always come through our interaction unless it just finished.
	login.checks.add(
		new interactionPolicy.Check('idp_evaluate', 'idp evaluates every sign-in', (ctx: KoaContextWithOIDC) =>
			ctx.oidc.result?.login ? interactionPolicy.Check.NO_NEED_TO_PROMPT : interactionPolicy.Check.REQUEST_PROMPT
		),
		0
	);

	const configuration: Configuration = {
		clients,
		adapter: adapterFactory(rt),
		jwks: { keys: keys.map((k) => k.jwk) as Configuration['jwks'] extends { keys: infer K } ? K : never },
		cookies: {
			keys: [rt.keys.cookies.toString('base64url')],
			long: { signed: true, sameSite: 'lax' },
			short: { signed: true, sameSite: 'lax' },
			names: { session: '_idp_oidc_session', interaction: '_idp_interaction', resume: '_idp_resume' }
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
			profile: ['name', 'preferred_username', 'nickname', 'picture', 'updated_at'],
			email: ['email', 'email_verified'],
			groups: ['groups']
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
					// Skip the confirmation page: our own sign-out flow already confirmed.
					ctx.body = `<!doctype html><html><head><title>Signing out…</title></head><body>${form}<script>document.forms[0].submit()</script><noscript><button form="op.logoutForm" name="logout" value="yes">Sign out</button></noscript></body></html>`.replace(
						'</form>',
						'<input type="hidden" name="logout" value="yes"></form>'
					);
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
		findAccount: async (ctx, sub) => {
			const user = await rt.db.selectFrom('users').selectAll().where('id', '=', sub).executeTakeFirst();
			if (!user || user.disabled_at) return undefined;
			return {
				accountId: sub,
				claims: async (_use, scope, _claims, rejected) => {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					const clientId = ctx.oidc.client?.clientId;
					const client = clientId ? clientByOidcId(rt.config, clientId) : undefined;
					return (await accountClaims(rt, user, client, new Set(scope.split(' ')), rejected)) as { sub: string };
				}
			};
		},
		loadExistingGrant: async (ctx) => {
			const grantId = ctx.oidc.result?.consent?.grantId || ctx.oidc.session!.grantIdFor(ctx.oidc.client!.clientId);
			return grantId ? ctx.oidc.provider.Grant.find(grantId) : undefined;
		},
		issueRefreshToken: async (_ctx, client, code) =>
			client.grantTypeAllowed('refresh_token') && (code.scopes.has('offline_access') || client.applicationType === 'native'),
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
				const ref = await recordRedirectBlock(rt, client.clientId, params.redirect_uri, ctx.get('cookie'));
				ctx.redirect(`/error/redirect?ref=${encodeURIComponent(ref)}`);
				return;
			}
			const ref = refCode();
			await audit(rt, {
				action: 'oidc.error',
				ref,
				client: client ? (clientByOidcId(rt.config, client.clientId)?.key ?? client.clientId) : null,
				details: { error: out.error, description: out.error_description }
			});
			rt.log.warn({ ref, error: out.error, description: out.error_description }, 'oidc error');
			ctx.redirect(`/error?ref=${encodeURIComponent(ref)}${client ? `&client=${encodeURIComponent(client.clientId)}` : ''}`);
		},
		extraParams: [],
		clientBasedCORS: (_ctx, origin, client) => {
			const cl = clientByOidcId(rt.config, client.clientId);
			return !!cl && [cl.url, ...cl.redirectUris].some((u) => {
				try {
					return new URL(u!).origin === origin;
				} catch {
					return false;
				}
			});
		}
	};

	const provider = new Provider(c.url, configuration);
	provider.proxy = true;

	// Apps like Immich register both a web callback and a mobile custom scheme on one client.
	// Our config validation already rejects relative and javascript:/data: URIs, so the
	// per-application-type checks are relaxed to allow that mix.
	const S = (provider.Client as unknown as { Schema: { prototype: { redirectUris: (this: { invalidate(m: string): void }, uris?: string[], label?: string) => void } } }).Schema.prototype;
	S.redirectUris = function (this: { invalidate(m: string): void; redirect_uris?: string[] }, uris: string[] = this.redirect_uris ?? [], label = 'redirect_uris') {
		for (const u of uris) {
			const parsed = URL.parse(u);
			if (!parsed) this.invalidate(`${label} must only contain valid uris`);
			else if (parsed.href.includes('#')) this.invalidate(`${label} must not contain fragments`);
			else if (/^(javascript|data|vbscript|file):$/.test(parsed.protocol)) this.invalidate(`${label} must not use the ${parsed.protocol} scheme`);
		}
	};

	// Accept the previous secret generation for 24 hours after a rotation, and hashed secrets.
	const P = provider.Client.prototype as unknown as { compareClientSecret: (this: { clientId: string; clientSecret: string }, actual: string) => Promise<boolean> };
	const original = P.compareClientSecret;
	P.compareClientSecret = async function (actual: string) {
		if (await original.call(this, actual)) return true;
		const cl = clientByOidcId(rt.config, this.clientId);
		if (!cl) return false;
		if (cl.secret && 'hash' in cl.secret) {
			const { verifyPassword } = await import('../auth/factors.ts');
			return verifyPassword(cl.secret.hash, actual);
		}
		const { prev } = await clientGeneration(rt, cl.key);
		return prev !== null && deriveClientSecret(rt.keys, this.clientId, prev, cl.secretPrefix) === actual;
	};

	provider.on('authorization.success', (ctx: KoaContextWithOIDC) => void onAuthorized(rt, ctx));
	provider.on('server_error', (_ctx: unknown, err: Error) => rt.log.error({ err }, 'oidc server error'));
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
			.values({ session_id: sha256(token), client_key: cl.key, user_id: session.accountId, sid, oidc_session: session.uid, at: now })
			.onConflict((oc) => oc.columns(['session_id', 'client_key']).doUpdateSet({ sid, oidc_session: session.uid, at: now }))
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
	rt.hooks.onConfig.push(async () => {
		try {
			await rebuildProvider(rt);
		} catch (e) {
			rt.log.error({ err: e }, 'rebuilding the OIDC provider failed');
		}
	});
}

export function isOidcPath(pathname: string): boolean {
	return pathname.startsWith(OIDC_PREFIX + '/') || pathname.startsWith('/.well-known/openid-configuration') || pathname === '/.well-known/oauth-authorization-server';
}
