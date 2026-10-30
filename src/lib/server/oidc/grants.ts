// The Grant an authorization ends with: the requested OIDC scopes, any claims asked for with
// the claims parameter, and the client's attribute claims. Our own consent screen (or the
// client's consent: false) has already decided the person agrees.
// A grant only ever grows here; dropping things is done by revoking it (security page, access loss).
import type Provider from 'oidc-provider';
import type { Runtime } from '../runtime.ts';
import type { ResolvedClient } from '../config/resolve.ts';

export function claimsParamNames(raw: unknown): string[] {
	if (!raw) return [];
	try {
		const p = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
			id_token?: object;
			userinfo?: object;
		};
		return [...Object.keys(p?.id_token ?? {}), ...Object.keys(p?.userinfo ?? {})];
	} catch {
		return [];
	}
}

/** Standard claims and the scope that releases them. */
export const SCOPE_OF_CLAIM: Record<string, string> = {
	name: 'profile',
	preferred_username: 'profile',
	nickname: 'profile',
	picture: 'profile',
	updated_at: 'profile',
	given_name: 'profile',
	family_name: 'profile',
	email: 'email',
	email_verified: 'email',
	groups: 'groups'
};

/**
 * Claims from the claims parameter a client may get: a scoped claim only when that scope is
 * in the client's `scopes:` (the claims parameter must not get around it). Anything else
 * (acr, auth_time, the client's own attribute claims) is decided elsewhere.
 */
export function allowedClaimNames(names: string[], cl: ResolvedClient | undefined): string[] {
	return names.filter((n) => {
		const sc = SCOPE_OF_CLAIM[n];
		return !sc || (!!cl && cl.allowedScopes.includes(sc));
	});
}

export async function grantFor(
	rt: Runtime,
	provider: Provider,
	accountId: string,
	clientId: string,
	cl: ResolvedClient | undefined,
	params: Record<string, unknown>,
	existingGrantId?: string
): Promise<string> {
	// The grant this oidc-provider session already has for the client is extended rather than
	// a new year-long Grant saved for every authorization.
	const existing = existingGrantId ? await provider.Grant.find(existingGrantId) : undefined;
	const grant =
		existing && existing.accountId === accountId && existing.clientId === clientId
			? existing
			: new provider.Grant({ accountId, clientId });
	const scope = String(params.scope ?? 'openid');
	grant.addOIDCScope(scope.split(' ').filter(Boolean).join(' '));
	// Claims asked for individually only when the client may have their scope at all.
	const names = allowedClaimNames(claimsParamNames(params.claims), cl);
	if (names.length) grant.addOIDCClaims(names);
	const attrClaims = (cl?.attributes ?? [])
		.map((k) => rt.config.attributes.get(k)?.claimName)
		.filter(Boolean) as string[];
	if (attrClaims.length) grant.addOIDCClaims(attrClaims);
	return grant.save();
}
