// The LLDAP-compatible view of people and groups that the LDAP server serves.
//
//   <base>                          the naming context (dcObject)
//   ou=people,<base>                users: uid=<username> (or entryUUID=<uuid> with ldap.dn_attribute: entryUUID)
//   ou=groups,<base>                groups: cn=<group key>
//   uid=<client key>,ou=service,<base>
//                                   bind DN of an LDAP client's service account (not listed in searches);
//                                   its password is derived: deriveSecret(keys, "ldap-service:v1:<client key>")
//
// Who sees what:
// - a service account sees the groups in its client's `service_account.can_see.groups` ("*" = all),
//   the people in those groups, and the attributes in `can_see.attributes` (by claim name);
//   a client without `service_account` uses its `allowed_groups` and `attributes`.
// - a person bound with an app password sees their own entry and the groups of theirs the client can see.
// - anonymous binds see the root DSE only.
import crypto from 'node:crypto';
import type { Runtime } from '../runtime.ts';
import type { Config, ResolvedClient } from '../config/resolve.ts';
import type { User } from '../db/schema.ts';
import { deriveSecret } from '../crypto.ts';
import { escapeDnValue, OID, type Attr, type Entry } from './protocol.ts';

export type Principal =
	| { kind: 'anonymous' }
	| { kind: 'service'; client: string; dn: string }
	| { kind: 'user'; userId: string; client: string; dn: string; appPasswordId?: string };

export function servicePassword(rt: Runtime, clientKey: string): string {
	return deriveSecret(rt.keys, 'ldap-service:v1:' + clientKey);
}

export function serviceDn(c: Config, clientKey: string): string {
	return `uid=${escapeDnValue(clientKey)},ou=service,${c.ldap.baseDn}`;
}

export const peopleDn = (c: Config) => `ou=people,${c.ldap.baseDn}`;
export const groupsDn = (c: Config) => `ou=groups,${c.ldap.baseDn}`;

export function userDn(c: Config, u: Pick<User, 'id' | 'username'>): string {
	return c.ldap.dnAttribute === 'entryUUID'
		? `entryUUID=${u.id},${peopleDn(c)}`
		: `uid=${escapeDnValue(u.username)},${peopleDn(c)}`;
}

export function groupDn(c: Config, key: string): string {
	return `cn=${escapeDnValue(key)},${groupsDn(c)}`;
}

/** Stable UUID (v5 layout, SHA-1) for a group key. */
export function groupUuid(key: string): string {
	const h = crypto
		.createHash('sha1')
		.update('idp-ldap-group:' + key)
		.digest();
	h[6] = (h[6] & 0x0f) | 0x50;
	h[8] = (h[8] & 0x3f) | 0x80;
	const x = h.subarray(0, 16).toString('hex');
	return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** LDAP GeneralizedTime: 20260131093000Z */
export function generalizedTime(ms: number): string {
	return new Date(ms)
		.toISOString()
		.replace(/[-:T]/g, '')
		.replace(/\.\d+Z$/, 'Z');
}

/** Groups and attributes an LDAP client's service account can see. */
export function clientScope(
	c: Config,
	cl: ResolvedClient
): { groups: string[]; attributes: string[] } {
	const wanted = cl.canSee?.groups ?? cl.allowedGroups;
	const groups = wanted.includes('*')
		? [...c.groups.keys()]
		: wanted.filter((g) => c.groups.has(g));
	const attributes = (cl.canSee?.attributes ?? cl.attributes).filter((a) => c.attributes.has(a));
	return { groups, attributes };
}

export function rootDse(c: Config): Entry {
	return {
		dn: '',
		attrs: [
			{ name: 'objectClass', values: ['top'] },
			{ name: 'namingContexts', values: [c.ldap.baseDn] },
			{ name: 'supportedLDAPVersion', values: ['3'] },
			{ name: 'supportedExtension', values: [OID.whoAmI] },
			{ name: 'supportedControl', values: [OID.pagedResults] },
			{ name: 'vendorName', values: ['idp'] },
			{ name: 'vendorVersion', values: ['idp'] }
		]
	};
}

function attrValues(v: unknown): string[] {
	if (v === null || v === undefined) return [];
	if (Array.isArray(v)) return v.map(String);
	if (typeof v === 'boolean') return [v ? 'TRUE' : 'FALSE'];
	return [String(v)];
}

function splitName(name: string): { given: string; sn: string } {
	const parts = name.trim().split(/\s+/);
	if (parts.length < 2) return { given: parts[0] ?? '', sn: parts[0] ?? '' };
	return { given: parts[0], sn: parts.slice(1).join(' ') };
}

/** Every entry the principal may see (the root DSE is handled separately). */
export async function entriesFor(rt: Runtime, p: Principal): Promise<Entry[]> {
	if (p.kind === 'anonymous') return [];
	const c = rt.config;
	const cl = c.clients.get(p.client);
	if (!cl || cl.type !== 'ldap') return [];
	const scope = clientScope(c, cl);
	const allGroups =
		cl.canSee?.groups.includes('*') || (!cl.canSee && cl.allowedGroups.includes('*'));

	const memberships = await rt.db
		.selectFrom('memberships')
		.select(['user_id', 'group_key'])
		.execute();
	let users = await rt.db
		.selectFrom('users')
		.selectAll()
		.where('disabled_at', 'is', null)
		.execute();
	const groupsOf = new Map<string, string[]>();
	for (const m of memberships) {
		if (!scope.groups.includes(m.group_key)) continue;
		const list = groupsOf.get(m.user_id) ?? [];
		list.push(m.group_key);
		groupsOf.set(m.user_id, list);
	}
	let visibleGroups = scope.groups;
	if (p.kind === 'user') {
		users = users.filter((u) => u.id === p.userId);
		visibleGroups = groupsOf.get(p.userId) ?? [];
	} else if (!allGroups) users = users.filter((u) => groupsOf.has(u.id));

	const attrRows =
		scope.attributes.length && users.length
			? await rt.db
					.selectFrom('attribute_values')
					.select(['user_id', 'attr_key', 'value'])
					.where('attr_key', 'in', scope.attributes)
					.where(
						'user_id',
						'in',
						users.map((u) => u.id)
					)
					.execute()
			: [];
	const stored = new Map<string, Map<string, unknown>>();
	for (const r of attrRows) {
		const m = stored.get(r.user_id) ?? new Map<string, unknown>();
		m.set(r.attr_key, JSON.parse(r.value));
		stored.set(r.user_id, m);
	}

	const base = c.ldap.baseDn;
	const firstRdn = /^([^=]+)=([^,]*)/.exec(base);
	const out: Entry[] = [
		{
			dn: base,
			attrs: [
				{ name: 'objectClass', values: ['top', 'dcObject', 'organization'] },
				...(firstRdn ? [{ name: firstRdn[1], values: [firstRdn[2]] }] : []),
				{ name: 'o', values: [c.branding.name] }
			]
		},
		{
			dn: peopleDn(c),
			attrs: [
				{ name: 'objectClass', values: ['top', 'organizationalUnit'] },
				{ name: 'ou', values: ['people'] }
			]
		},
		{
			dn: groupsDn(c),
			attrs: [
				{ name: 'objectClass', values: ['top', 'organizationalUnit'] },
				{ name: 'ou', values: ['groups'] }
			]
		}
	];

	const visibleIds = new Set(users.map((u) => u.id));
	const dnOf = new Map(users.map((u) => [u.id, userDn(c, u)]));
	for (const u of users) {
		const { given, sn } = splitName(u.name || u.username);
		const attrs: Attr[] = [
			{ name: 'objectClass', values: ['inetOrgPerson', 'posixAccount', 'mailAccount', 'person'] },
			{ name: 'uid', values: [u.username] },
			{ name: 'cn', values: [u.name || u.username] },
			{ name: 'displayName', values: [u.name || u.username] },
			{ name: 'givenName', values: [given] },
			{ name: 'sn', values: [sn] },
			...(u.email ? [{ name: 'mail', values: [u.email] }] : []),
			{ name: 'entryUUID', values: [u.id] },
			{
				name: 'memberOf',
				values: (groupsOf.get(u.id) ?? [])
					.filter((g) => visibleGroups.includes(g))
					.map((g) => groupDn(c, g))
			},
			{ name: 'createTimestamp', values: [generalizedTime(u.created_at)], operational: true }
		];
		const vals = stored.get(u.id);
		for (const key of scope.attributes) {
			const a = c.attributes.get(key)!;
			const v = vals?.has(key) ? vals.get(key) : a.default;
			const vs = attrValues(v);
			if (vs.length) attrs.push({ name: a.claimName, values: vs });
		}
		out.push({ dn: dnOf.get(u.id)!, attrs: attrs.filter((a) => a.values.length) });
	}

	for (const g of visibleGroups) {
		const def = c.groups.get(g);
		if (!def) continue;
		const members = memberships
			.filter((m) => m.group_key === g && visibleIds.has(m.user_id))
			.map((m) => dnOf.get(m.user_id)!);
		out.push({
			dn: groupDn(c, g),
			attrs: [
				{ name: 'objectClass', values: ['groupOfUniqueNames', 'groupOfNames'] },
				{ name: 'cn', values: [g] },
				...(def.description ? [{ name: 'description', values: [def.description] }] : []),
				{ name: 'member', values: members },
				{ name: 'uniqueMember', values: members },
				{ name: 'entryUUID', values: [groupUuid(g)] }
			].filter((a) => a.values.length)
		});
	}
	return out;
}
