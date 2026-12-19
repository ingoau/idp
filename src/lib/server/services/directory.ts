// Users, memberships, attributes and what they add up to: which apps someone can open,
// which level they need, and what they may manage.
import type { Runtime } from '../runtime.ts';
import type { User } from '../db/schema.ts';
import type { Config, ResolvedBookmark, ResolvedClient, ResolvedRule } from '../config/resolve.ts';
import { maxLevel } from '../config/resolve.ts';
import type { Level } from '../config/schema.ts';
import { audit, type Actor } from './audit.ts';

export const USERNAME_RE = /^[a-z][a-z0-9._-]{1,31}$/;
export const RESERVED_USERNAMES = new Set(['admin', 'root', 'system', 'idp', 'administrator']);

export function validateUsername(u: string): string | null {
	if (!USERNAME_RE.test(u))
		return 'Use 2–32 lowercase letters, digits, . _ or -, starting with a letter';
	if (RESERVED_USERNAMES.has(u)) return `“${u}” is reserved`;
	return null;
}

export async function findUserByLogin(rt: Runtime, login: string): Promise<User | undefined> {
	const l = login.trim();
	if (!l) return undefined;
	if (l.includes('@'))
		return rt.db
			.selectFrom('users')
			.selectAll()
			.where('email', '=', l.toLowerCase())
			.executeTakeFirst();
	return rt.db
		.selectFrom('users')
		.selectAll()
		.where('username', '=', l.toLowerCase())
		.executeTakeFirst();
}

export async function getUser(rt: Runtime, id: string): Promise<User | undefined> {
	return rt.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
}

/** Group keys the user is in that still exist in config. */
export async function userGroups(rt: Runtime, userId: string): Promise<string[]> {
	const rows = await rt.db
		.selectFrom('memberships')
		.select('group_key')
		.where('user_id', '=', userId)
		.execute();
	return rows.map((r) => r.group_key).filter((g) => rt.config.groups.has(g));
}

export function inAllowed(allowed: string[], groups: string[]): boolean {
	return allowed.includes('*') || allowed.some((g) => groups.includes(g));
}

export interface App {
	key: string; // client key, `fa:<host>` or `bm:<key>`
	kind: 'oidc' | 'forward-auth' | 'ldap' | 'bookmark';
	name: string;
	icon: string;
	iconUrl?: string;
	category?: string;
	url?: string;
	level: Level;
	hidden: boolean;
	description?: string;
	client?: ResolvedClient;
	rule?: ResolvedRule;
	bookmark?: ResolvedBookmark;
}

export function allApps(c: Config): App[] {
	const apps: App[] = [];
	for (const cl of c.clients.values())
		apps.push({
			key: cl.key,
			kind: cl.type === 'ldap' ? 'ldap' : 'oidc',
			name: cl.name,
			icon: cl.icon,
			iconUrl: cl.iconUrl,
			category: cl.category,
			url: cl.launchUrl,
			level: cl.level,
			hidden: cl.hidden || cl.type === 'ldap' || !cl.launchUrl,
			description: cl.description,
			client: cl
		});
	for (const r of c.forwardAuth.rules)
		apps.push({
			key: `fa:${r.host}`,
			kind: 'forward-auth',
			name: r.name,
			icon: r.icon,
			iconUrl: r.iconUrl,
			category: r.category,
			url: `https://${r.host}`,
			level: r.level,
			hidden: r.hidden,
			description: r.description,
			rule: r
		});
	// Bookmarks are plain links: nothing to sign in to, so they never raise the level.
	for (const b of c.bookmarks.values())
		apps.push({
			key: `bm:${b.key}`,
			kind: 'bookmark',
			name: b.name,
			icon: b.icon,
			iconUrl: b.iconUrl,
			category: b.category,
			url: b.url,
			level: 'basic',
			hidden: b.hidden,
			description: b.description,
			bookmark: b
		});
	return apps;
}

export function appAllowed(app: App): string[] {
	return app.client?.allowedGroups ?? app.rule?.allowedGroups ?? app.bookmark?.allowedGroups ?? [];
}

/** Apps the user can open (including hidden ones). */
export function appsFor(c: Config, groups: string[]): App[] {
	return allApps(c).filter((a) => inAllowed(appAllowed(a), groups));
}

/** Groups that give access to an app (excluding "*"). */
export function groupsGranting(c: Config, app: App): string[] {
	return appAllowed(app).filter((g) => g !== '*');
}

/** The level a user must be able to reach: the highest among the apps they can open. */
export function requiredLevel(c: Config, groups: string[]): { level: Level; because?: App } {
	let level: Level = 'basic';
	let because: App | undefined;
	for (const a of appsFor(c, groups)) {
		const next = maxLevel(level, a.level);
		if (next !== level) {
			level = next;
			because = a;
		}
	}
	if (isAdminGroups(c, groups)) {
		const admin = maxLevel(c.admin.level, c.admin.sensitiveLevel);
		if (maxLevel(level, admin) !== level) level = maxLevel(level, admin);
	}
	return { level, because };
}

export function isAdminGroups(c: Config, groups: string[]): boolean {
	return groups.some((g) => c.groups.get(g)?.isAdmin);
}

export interface Permissions {
	admin: boolean;
	manages: Set<string>;
	invites: Set<string>;
	editAttributes: { attributes: string[]; usersIn: string[] }[];
}

export function permissionsFor(c: Config, groups: string[]): Permissions {
	const p: Permissions = {
		admin: false,
		manages: new Set(),
		invites: new Set(),
		editAttributes: []
	};
	for (const g of groups) {
		const def = c.groups.get(g);
		if (!def) continue;
		if (def.isAdmin) p.admin = true;
		def.manages.forEach((x) => p.manages.add(x));
		def.invites.forEach((x) => p.invites.add(x));
		p.editAttributes.push(...def.editAttributes);
	}
	if (p.admin) {
		for (const k of c.groups.keys()) {
			p.manages.add(k);
			p.invites.add(k);
		}
	}
	return p;
}

export function canManage(p: Permissions, group: string): boolean {
	return p.admin || p.manages.has(group);
}

/** Managers of a group: members of groups whose permissions manage it (not admins). */
export async function managersOf(
	rt: Runtime,
	group: string
): Promise<{ id: string; name: string; username: string; email: string | null }[]> {
	const managing = [...rt.config.groups.values()]
		.filter((g) => g.manages.includes(group))
		.map((g) => g.key);
	if (!managing.length) return [];
	return rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.select(['users.id', 'users.name', 'users.username', 'users.email'])
		.where('memberships.group_key', 'in', managing)
		.where('users.disabled_at', 'is', null)
		.distinct()
		.execute();
}

export async function adminUsers(rt: Runtime) {
	const groups = [...rt.config.groups.values()].filter((g) => g.isAdmin).map((g) => g.key);
	if (!groups.length) return [];
	return rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.select(['users.id', 'users.name', 'users.username', 'users.email'])
		.where('memberships.group_key', 'in', groups)
		.where('users.disabled_at', 'is', null)
		.distinct()
		.execute();
}

export class DirectoryError extends Error {}

export async function addMember(
	rt: Runtime,
	userId: string,
	group: string,
	opts: { source: string; actor?: Actor; upstream?: string | null }
) {
	if (!rt.config.groups.has(group)) throw new DirectoryError(`There's no group called ${group}`);
	const res = await rt.db
		.insertInto('memberships')
		.values({
			user_id: userId,
			group_key: group,
			source: opts.source,
			upstream: opts.upstream ?? null,
			added_by: opts.actor?.id ?? null,
			added_at: Date.now()
		})
		.onConflict((oc) => oc.columns(['user_id', 'group_key']).doNothing())
		.executeTakeFirst();
	if (!res.numInsertedOrUpdatedRows) return false;
	// Any pending request for it is now moot.
	await rt.db
		.updateTable('join_requests')
		.set({ status: 'approved', decided_at: Date.now(), decided_by: opts.actor?.id ?? null })
		.where('user_id', '=', userId)
		.where('group_key', '=', group)
		.where('status', '=', 'pending')
		.execute();
	const user = await getUser(rt, userId);
	await audit(rt, {
		action: 'group.member_added',
		actor: opts.actor,
		target: { type: 'user', id: userId, name: user?.name },
		details: { group, source: opts.source }
	});
	await afterMembershipChange(rt, userId, [group]);
	return true;
}

export async function removeMember(
	rt: Runtime,
	userId: string,
	group: string,
	opts: { actor?: Actor; force?: boolean }
) {
	const c = rt.config;
	const def = c.groups.get(group);
	if (def?.isAdmin && !opts.force) {
		const others = await rt.db
			.selectFrom('memberships')
			.innerJoin('users', 'users.id', 'memberships.user_id')
			.select('user_id')
			.where('group_key', '=', group)
			.where('user_id', '!=', userId)
			.where('users.disabled_at', 'is', null)
			.execute();
		const otherAdminGroups = [...c.groups.values()]
			.filter((g) => g.isAdmin && g.key !== group)
			.map((g) => g.key);
		const otherAdmins = otherAdminGroups.length
			? await rt.db
					.selectFrom('memberships')
					.innerJoin('users', 'users.id', 'memberships.user_id')
					.select('user_id')
					.where('group_key', 'in', otherAdminGroups)
					.where('user_id', '!=', userId)
					.where('users.disabled_at', 'is', null)
					.execute()
			: [];
		if (!others.length && !otherAdmins.length)
			throw new DirectoryError(`${group} needs at least one member, or nobody could run idp`);
	}
	const res = await rt.db
		.deleteFrom('memberships')
		.where('user_id', '=', userId)
		.where('group_key', '=', group)
		.executeTakeFirst();
	if (!res.numDeletedRows) return false;
	const user = await getUser(rt, userId);
	await audit(rt, {
		action: 'group.member_removed',
		actor: opts.actor,
		target: { type: 'user', id: userId, name: user?.name },
		details: { group }
	});
	await afterMembershipChange(rt, userId, [group]);
	return true;
}

/** Whether `userId` is the only enabled member of every admin group (so can't go). */
export async function isLastAdmin(rt: Runtime, userId: string): Promise<boolean> {
	const adminGroups = [...rt.config.groups.values()].filter((g) => g.isAdmin).map((g) => g.key);
	if (!adminGroups.length) return false;
	const mine = await rt.db
		.selectFrom('memberships')
		.select('user_id')
		.where('user_id', '=', userId)
		.where('group_key', 'in', adminGroups)
		.executeTakeFirst();
	if (!mine) return false;
	const other = await rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.select('user_id')
		.where('group_key', 'in', adminGroups)
		.where('user_id', '!=', userId)
		.where('users.disabled_at', 'is', null)
		.executeTakeFirst();
	return !other;
}

/** Recompute enrolment requirement and notify listeners after group changes. */
export async function afterMembershipChange(rt: Runtime, userId: string, groups: string[]) {
	const { updateEnrolmentRequirement } = await import('../auth/enrolment.ts');
	await updateEnrolmentRequirement(rt, userId);
	rt.bus.publish({ type: 'membership-changed', userIds: [userId], groups });
	rt.bus.publish({ type: 'apps-changed', userIds: [userId] });
	const { onAccessMaybeLost } = await import('../oidc/backchannel.ts');
	onAccessMaybeLost(rt, userId).catch((e) =>
		rt.log.error({ err: e, userId }, 'revoking app access after a group change failed')
	);
}

// Attributes ---------------------------------------------------------------

export type AttrValue = string | number | boolean | string[] | null;

export async function attributeValues(
	rt: Runtime,
	userId: string
): Promise<Record<string, AttrValue>> {
	const rows = await rt.db
		.selectFrom('attribute_values')
		.select(['attr_key', 'value'])
		.where('user_id', '=', userId)
		.execute();
	const stored = new Map(rows.map((r) => [r.attr_key, JSON.parse(r.value) as AttrValue]));
	const out: Record<string, AttrValue> = {};
	for (const [k, a] of rt.config.attributes)
		out[k] = stored.has(k) ? stored.get(k)! : ((a.default as AttrValue) ?? null);
	return out;
}

export function coerceAttribute(rt: Runtime, key: string, raw: unknown): AttrValue {
	const a = rt.config.attributes.get(key);
	if (!a) throw new DirectoryError(`Unknown attribute ${key}`);
	if (raw === null || raw === '' || raw === undefined) return null;
	switch (a.type) {
		case 'int': {
			const n = Number(String(raw).replace(/[^\d-]/g, ''));
			if (!Number.isInteger(n))
				throw new DirectoryError(`${a.label ?? key} must be a whole number`);
			return n;
		}
		case 'bool':
			return raw === true || raw === 'true' || raw === 'on' || raw === '1';
		case 'enum':
			if (!a.values?.includes(String(raw)))
				throw new DirectoryError(`${a.label ?? key} must be one of ${a.values?.join(', ')}`);
			return String(raw);
		case 'list':
			return Array.isArray(raw)
				? raw.map(String)
				: String(raw)
						.split(',')
						.map((s) => s.trim())
						.filter(Boolean);
		default:
			return String(raw).slice(0, 1000);
	}
}

export async function setAttribute(
	rt: Runtime,
	userId: string,
	key: string,
	raw: unknown,
	actor?: Actor
) {
	const value = coerceAttribute(rt, key, raw);
	const now = Date.now();
	if (value === null)
		await rt.db
			.deleteFrom('attribute_values')
			.where('user_id', '=', userId)
			.where('attr_key', '=', key)
			.execute();
	else
		await rt.db
			.insertInto('attribute_values')
			.values({
				user_id: userId,
				attr_key: key,
				value: JSON.stringify(value),
				updated_at: now,
				updated_by: actor?.id ?? null
			})
			.onConflict((oc) =>
				oc.columns(['user_id', 'attr_key']).doUpdateSet({
					value: JSON.stringify(value),
					updated_at: now,
					updated_by: actor?.id ?? null
				})
			)
			.execute();
	await audit(rt, {
		action: 'user.attribute_changed',
		actor,
		target: { type: 'user', id: userId },
		details: { attribute: key }
	});
	rt.bus.publish({ type: 'user-changed', userId });
}

/** Whether `actor` (with groups) may edit `key` on `target` (with groups). */
export function canEditAttribute(
	c: Config,
	actorPerms: Permissions,
	key: string,
	targetGroups: string[],
	self: boolean
): boolean {
	if (actorPerms.admin) return true;
	if (self && c.attributes.get(key)?.user_editable) return true;
	return actorPerms.editAttributes.some(
		(e) => e.attributes.includes(key) && e.usersIn.some((g) => targetGroups.includes(g))
	);
}

export function formatAttr(c: Config, key: string, v: AttrValue): string {
	const a = c.attributes.get(key);
	if (v === null || v === undefined) return '—';
	if (typeof v === 'boolean') return v ? 'Yes' : 'No';
	if (Array.isArray(v)) return v.join(', ');
	return a?.unit ? `${v} ${a.unit}` : String(v);
}
