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
	const names = claimsParamNames(params.claims);
	if (names.length) grant.addOIDCClaims(names);
	const attrClaims = (cl?.attributes ?? [])
		.map((k) => rt.config.attributes.get(k)?.claimName)
		.filter(Boolean) as string[];
	if (attrClaims.length) grant.addOIDCClaims(attrClaims);
	return grant.save();
}
