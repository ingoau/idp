// Redirect URI mismatches: always explained to admins; one-click fix only when the scheme,
// host and port match the client's url exactly and just the path differs.
import type { Runtime } from '../runtime.ts';
import { refCode, sha256 } from '../crypto.ts';
import { audit } from '../services/audit.ts';
import { clientByOidcId } from './provider.ts';

export const MAX_BLOCKS_PER_CLIENT = 50;

export function sameSite(clientUrl: string | undefined, uri: string): boolean {
	if (!clientUrl) return false;
	try {
		const a = new URL(clientUrl);
		const b = new URL(uri);
		// A one-click allow only for a plain path: no query string or fragment smuggled along.
		if (b.search || b.hash || /[?#]/.test(uri)) return false;
		return a.protocol === b.protocol && a.host === b.host && /^https?:$/.test(b.protocol);
	} catch {
		return false;
	}
}

export async function recordRedirectBlock(
	rt: Runtime,
	clientId: string,
	uri: string,
	cookieHeader?: string
): Promise<string> {
	const cl = clientByOidcId(rt.config, clientId);
	const key = cl?.key ?? clientId;
	const same = sameSite(cl?.url, uri) ? 1 : 0;
	const now = Date.now();
	// Who was it? Look the session up from the cookie, if any.
	let userId: string | null = null;
	const m = /(?:^|;\s*)(?:__Host-)?idp_session=([^;]+)/.exec(cookieHeader ?? '');
	if (m) {
		const s = await rt.db
			.selectFrom('sessions')
			.select('user_id')
			.where('id', '=', sha256(decodeURIComponent(m[1])))
			.executeTakeFirst();
		userId = s?.user_id ?? null;
	}
	const existing = await rt.db
		.selectFrom('redirect_blocks')
		.selectAll()
		.where('client_key', '=', key)
		.where('uri', '=', uri)
		.where('resolved_at', 'is', null)
		.executeTakeFirst();
	const ref = refCode();
	if (existing)
		await rt.db
			.updateTable('redirect_blocks')
			.set({ count: existing.count + 1, last_at: now, ref, user_id: userId ?? existing.user_id })
			.where('id', '=', existing.id)
			.execute();
	else {
		await rt.db
			.insertInto('redirect_blocks')
			.values({
				client_key: key,
				uri,
				same_site: same,
				count: 1,
				first_at: now,
				last_at: now,
				ref,
				user_id: userId,
				resolved_at: null
			})
			.execute();
		// Bounded: random URIs can't grow the table without limit.
		const keep = await rt.db
			.selectFrom('redirect_blocks')
			.select('id')
			.where('client_key', '=', key)
			.orderBy('last_at', 'desc')
			.orderBy('id', 'desc')
			.limit(MAX_BLOCKS_PER_CLIENT)
			.execute();
		if (keep.length === MAX_BLOCKS_PER_CLIENT)
			await rt.db
				.deleteFrom('redirect_blocks')
				.where('client_key', '=', key)
				.where(
					'id',
					'not in',
					keep.map((k) => k.id)
				)
				.execute();
	}
	await audit(rt, {
		action: 'oidc.redirect_blocked',
		ref,
		client: key,
		target: userId ? { type: 'user', id: userId } : undefined,
		details: { uri, allowed: cl?.redirectUris ?? [], same_site: !!same }
	});
	return ref;
}

/** Housekeeping: resolved blocks and ones nobody has hit for 90 days go. */
export async function pruneRedirectBlocks(rt: Runtime, now = Date.now()) {
	await rt.db
		.deleteFrom('redirect_blocks')
		.where((eb) =>
			eb.or([eb('resolved_at', '<', now - 30 * 86400e3), eb('last_at', '<', now - 90 * 86400e3)])
		)
		.execute();
}
