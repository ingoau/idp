// Back-channel logout: on sign-out, a revoked session, a disabled user, or losing access to
// an app (that app only). Forward-auth apps get the same effect because every request is checked.
import type { Runtime } from '../runtime.ts';
import { oidc, clientByOidcId } from './provider.ts';
import { appsFor, userGroups } from '../services/directory.ts';

async function logoutClient(rt: Runtime, clientKey: string, userId: string, sid: string | null): Promise<boolean> {
	const o = oidc(rt);
	const cl = rt.config.clients.get(clientKey);
	if (!o || !cl?.backchannelLogoutUri || !sid) return false;
	try {
		const client = await o.provider.Client.find(cl.id);
		if (!client) return false;
		await (client as unknown as { backchannelLogout(sub: string, sid: string): Promise<void> }).backchannelLogout(userId, sid);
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
export async function backchannelForSessions(rt: Runtime, userId: string, sessionIds: string[]): Promise<number> {
	if (!sessionIds.length) return 0;
	const rows = await rt.db.selectFrom('client_logins').selectAll().where('session_id', 'in', sessionIds).execute();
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
	const groups = await userGroups(rt, userId);
	const allowed = new Set(appsFor(rt.config, groups).map((a) => a.key));
	const rows = await rt.db.selectFrom('client_logins').selectAll().where('user_id', '=', userId).execute();
	for (const r of rows) {
		if (allowed.has(r.client_key)) continue;
		await logoutClient(rt, r.client_key, userId, r.sid);
		await rt.db.deleteFrom('client_logins').where('session_id', '=', r.session_id).where('client_key', '=', r.client_key).execute();
		await revokeGrants(rt, userId, r.client_key);
	}
}

/** Delete grants (and with them refresh tokens) for a user at a client. */
export async function revokeGrants(rt: Runtime, userId: string, clientKey: string) {
	const cl = rt.config.clients.get(clientKey);
	if (!cl) return;
	const grants = await rt.db.selectFrom('oidc_store').select(['id', 'payload']).where('model', '=', 'Grant').execute();
	for (const g of grants) {
		const p = JSON.parse(g.payload);
		if (p.accountId !== userId || !cl.ids.includes(p.clientId)) continue;
		const grantId = g.id.slice('Grant:'.length);
		await rt.db.deleteFrom('oidc_store').where((eb) => eb.or([eb('grant_id', '=', grantId), eb('id', '=', g.id)])).execute();
	}
}

export function clientKeyFor(rt: Runtime, clientId: string) {
	return clientByOidcId(rt.config, clientId)?.key;
}
