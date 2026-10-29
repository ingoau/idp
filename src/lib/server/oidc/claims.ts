import type { Runtime } from '../runtime.ts';
import type { User } from '../db/schema.ts';
import type { ResolvedClient } from '../config/resolve.ts';
import { attributeValues, userGroups } from '../services/directory.ts';

/** Claims for a user as a given client sees them. */
export async function accountClaims(
	rt: Runtime,
	user: User,
	client: ResolvedClient | undefined,
	scopes: Set<string>,
	rejected: string[] = []
): Promise<Record<string, unknown>> {
	const c = rt.config;
	const out: Record<string, unknown> = { sub: user.id };
	if (scopes.has('profile')) {
		out.name = user.name;
		out.preferred_username = user.username;
		out.nickname = user.username;
		if (user.avatar) out.picture = `${c.url}/avatar/${user.id}`;
		out.updated_at = Math.floor((user.last_seen_at ?? user.created_at) / 1000);
	}
	if (scopes.has('email') && user.email) {
		out.email = user.email;
		out.email_verified = !!user.email_verified;
	}
	if (scopes.has('groups')) out.groups = await releasedGroups(rt, user.id, client);
	if (client?.attributes.length) {
		const values = await attributeValues(rt, user.id);
		for (const key of client.attributes) {
			const a = c.attributes.get(key);
			if (a && values[key] !== null && values[key] !== undefined) out[a.claimName] = values[key];
		}
	}
	for (const r of rejected) delete out[r];
	return out;
}

/** "Groups (only ones Mealie uses)" unless the client asks for all of them. */
export async function releasedGroups(
	rt: Runtime,
	userId: string,
	client: ResolvedClient | undefined
): Promise<string[]> {
	const groups = await userGroups(rt, userId);
	if (!client || client.groupsClaim === 'all' || client.allowedGroups.includes('*')) return groups;
	return groups.filter((g) => client.allowedGroups.includes(g));
}
