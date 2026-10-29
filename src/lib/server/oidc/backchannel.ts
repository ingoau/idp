// Back-channel logout: on sign-out, a revoked session, a disabled user, or losing access to
// an app (that app only). Forward-auth apps get the same effect because every request is checked.
import type { Runtime } from '../runtime.ts';
import { oidc, clientByOidcId } from './provider.ts';
import type { Config, ResolvedClient } from '../config/resolve.ts';
import { appsFor, userGroups } from '../services/directory.ts';

async function logoutClient(
	rt: Runtime,
	clientKey: string,
	userId: string,
	sid: string | null
): Promise<boolean> {
	const o = oidc(rt);
	const cl = rt.config.clients.get(clientKey);
	if (!o || !cl?.backchannelLogoutUri || !sid) return false;
	try {
		const client = await o.provider.Client.find(cl.id);
		if (!client) return false;
		await (
			client as unknown as { backchannelLogout(sub: string, sid: string): Promise<void> }
		).backchannelLogout(userId, sid);
		return true;
	} catch (e) {
		rt.log.warn({ err: e, client: clientKey }, 'back-channel logout failed');
		return false;
	}
}

async function destroyOidcSession(rt: Runtime, uid: string | null) {
	if (!uid) return;
	const o = oidc(rt);
	try {
		const s = await o?.provider.Session.findByUid(uid);
		if (s) await s.destroy();
	} catch {
		/* ignore */
	}
}

/** Returns how many apps were told. */
export async function backchannelForSessions(
	rt: Runtime,
	userId: string,
	sessionIds: string[]
): Promise<number> {
	if (!sessionIds.length) return 0;
	const rows = await rt.db
		.selectFrom('client_logins')
		.selectAll()
		.where('session_id', 'in', sessionIds)
		.execute();
	let n = 0;
	for (const r of rows) {
		if (await logoutClient(rt, r.client_key, userId, r.sid)) n++;
		await destroyOidcSession(rt, r.oidc_session);
	}
	await rt.db.deleteFrom('client_logins').where('session_id', 'in', sessionIds).execute();
	return n;
}

/** After group changes: log the user out of apps they can no longer open, and drop grants. */
export async function onAccessMaybeLost(rt: Runtime, userId: string) {
	const user = await rt.db
		.selectFrom('users')
		.select('disabled_at')
		.where('id', '=', userId)
		.executeTakeFirst();
	const groups = user && !user.disabled_at ? await userGroups(rt, userId) : [];
	const allowed = new Set(appsFor(rt.config, groups).map((a) => a.key));
	const rows = await rt.db
		.selectFrom('client_logins')
		.selectAll()
		.where('user_id', '=', userId)
		.execute();
	for (const r of rows) {
		if (allowed.has(r.client_key)) continue;
		await logoutClient(rt, r.client_key, userId, r.sid);
		await rt.db
			.deleteFrom('client_logins')
			.where('session_id', '=', r.session_id)
			.where('client_key', '=', r.client_key)
			.execute();
	}
	// Refresh tokens outlive sessions, so drop grants for every app they can't open, signed in or not.
	for (const cl of rt.config.clients.values())
		if (cl.type === 'oidc' && !allowed.has(cl.key)) await revokeGrantsForIds(rt, userId, cl.ids);
}

/**
 * After a config change: people who could open an app before but can't now (group dropped from
 * allowed_groups, app removed) are signed out of it and their grants revoked.
 */
export async function onConfigAccessChange(rt: Runtime, prev: Config): Promise<number> {
	const next = rt.config;
	const groupsGone = [...prev.groups.keys()].some((g) => !next.groups.has(g));
	const users = new Set<string>();
	for (const before of prev.clients.values()) {
		if (before.type !== 'oidc') continue;
		const after =
			next.clients.get(before.key) ??
			[...next.clients.values()].find((c) => c.renamedFrom.includes(before.key));
		const holders = await rt.db
			.selectFrom('oidc_store')
			.select('account_id')
			.distinct()
			.where('model', '=', 'Grant')
			.where('client_id', 'in', before.ids)
			.execute();
		if (!after || after.type !== 'oidc') {
			// The app is gone: everyone's grants go, and signed-in sessions are told.
			for (const r of holders)
				if (r.account_id) await revokeGrantsForIds(rt, r.account_id, before.ids);
			const logins = await rt.db
				.selectFrom('client_logins')
				.selectAll()
				.where('client_key', '=', before.key)
				.execute();
			for (const l of logins) await logoutRemovedClient(rt, before, l.user_id, l.sid);
			await rt.db.deleteFrom('client_logins').where('client_key', '=', before.key).execute();
			continue;
		}
		const same =
			before.allowedGroups.length === after.allowedGroups.length &&
			before.allowedGroups.every((g) => after.allowedGroups.includes(g));
		if (same && !groupsGone) continue;
		for (const r of holders) if (r.account_id) users.add(r.account_id);
		const logins = await rt.db
			.selectFrom('client_logins')
			.select('user_id')
			.distinct()
			.where('client_key', '=', after.key)
			.execute();
		for (const l of logins) users.add(l.user_id);
	}
	for (const u of users) await onAccessMaybeLost(rt, u);
	return users.size;
}

async function logoutRemovedClient(
	rt: Runtime,
	cl: ResolvedClient,
	userId: string,
	sid: string | null
) {
	if (!cl.backchannelLogoutUri || !sid) return;
	const { signingKeys } = await import('./provider.ts');
	try {
		// The provider no longer knows the client, so sign the logout token ourselves.
		const { importJWK, SignJWT } = await import('jose');
		const [k] = await signingKeys(rt);
		const key = await importJWK(k.jwk, 'RS256');
		const token = await new SignJWT({
			events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
			sid
		})
			.setProtectedHeader({ alg: 'RS256', kid: k.jwk.kid, typ: 'logout+jwt' })
			.setIssuer(rt.config.url)
			.setAudience(cl.id)
			.setSubject(userId)
			.setIssuedAt()
			.setJti(crypto.randomUUID())
			.setExpirationTime('2m')
			.sign(key);
		await fetch(cl.backchannelLogoutUri, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ logout_token: token }),
			signal: AbortSignal.timeout(10_000)
		});
	} catch (e) {
		rt.log.warn({ err: e, client: cl.key }, 'back-channel logout failed');
	}
}

/** Delete grants (and with them refresh tokens) for a user at a client. */
export async function revokeGrants(rt: Runtime, userId: string, clientKey: string) {
	const cl = rt.config.clients.get(clientKey);
	if (!cl) return;
	await revokeGrantsForIds(rt, userId, cl.ids);
}

export async function revokeGrantsForIds(rt: Runtime, userId: string, clientIds: string[]) {
	if (!clientIds.length) return;
	const grants = await rt.db
		.selectFrom('oidc_store')
		.select('id')
		.where('model', '=', 'Grant')
		.where('account_id', '=', userId)
		.where('client_id', 'in', clientIds)
		.execute();
	for (const g of grants) {
		const grantId = g.id.slice('Grant:'.length);
		await rt.db
			.deleteFrom('oidc_store')
			.where((eb) => eb.or([eb('grant_id', '=', grantId), eb('id', '=', g.id)]))
			.execute();
	}
}

/** Every grant and token of a user, at every client (disable, delete). */
export async function revokeAllGrants(rt: Runtime, userId: string) {
	const grants = await rt.db
		.selectFrom('oidc_store')
		.select('id')
		.where('model', '=', 'Grant')
		.where('account_id', '=', userId)
		.execute();
	const ids = grants.map((g) => g.id.slice('Grant:'.length));
	await rt.db
		.deleteFrom('oidc_store')
		.where((eb) =>
			eb.or([eb('account_id', '=', userId), ...(ids.length ? [eb('grant_id', 'in', ids)] : [])])
		)
		.execute();
}

export function clientKeyFor(rt: Runtime, clientId: string) {
	return clientByOidcId(rt.config, clientId)?.key;
}
