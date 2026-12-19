// Turns the merged raw config into a fully defaulted `Config`, and runs the checks
// that need the whole picture (references between groups, admin reachability, ...).
import {
	durationMs,
	LEVELS,
	RESERVED_CLAIMS,
	type AttributeConfig,
	type BookmarkConfig,
	type ClientConfig,
	type ForwardAuthRule,
	type GroupConfig,
	type Level,
	type Permission,
	type UpstreamConfig,
	type WebhookConfig
} from './schema.ts';
import type { Problem, RawConfig, Source } from './load.ts';
import { closest } from '../util/text.ts';
import { expandProxies, proxyEntryProblem } from '../util/net.ts';
import { palette, hueFromHex, type Palette } from '../branding.ts';

export interface ResolvedClient {
	key: string;
	id: string;
	ids: string[]; // id + previous_ids (+ old keys from renamed_from when client_id isn't set)
	/** What the derived secret is based on: client_id, else the oldest renamed_from key, else the key. */
	secretId: string;
	type: 'oidc' | 'ldap';
	name: string;
	description?: string;
	url?: string;
	redirectUris: string[];
	postLogoutRedirectUris: string[];
	backchannelLogoutUri?: string;
	public: boolean;
	secret?: ClientConfig['secret'];
	secretPrefix: boolean;
	tokenAuthMethod: 'client_secret_basic' | 'client_secret_post' | 'none';
	scopes: string[];
	/** Scopes the client may request (scopes, plus offline_access when scopes isn't set). */
	allowedScopes: string[];
	claims: string[];
	groupsClaim: 'all' | 'relevant';
	allowedGroups: string[];
	level: Level;
	maxAgeMs?: number;
	consent: boolean;
	attributes: string[];
	appPasswords: boolean;
	appPasswordsAboveBasic: boolean;
	icon: string;
	iconUrl?: string;
	category?: string;
	launchUrl?: string;
	hidden: boolean;
	canSee?: { groups: string[]; attributes: string[] };
	renamedFrom: string[];
	source?: Source;
}

export interface ResolvedGroup {
	key: string;
	description?: string;
	permissions: Permission[];
	isAdmin: boolean;
	manages: string[];
	invites: string[];
	editAttributes: { attributes: string[]; usersIn: string[] }[];
	requestableBy: string[];
	requestExpiryMs: number;
	leavable: boolean;
	hidden: boolean;
	renamedFrom: string[];
	source?: Source;
}

export interface ResolvedAttribute extends AttributeConfig {
	key: string;
	claimName: string;
	source?: Source;
}

export interface ResolvedRule {
	host: string;
	name: string;
	icon: string;
	iconUrl?: string;
	category?: string;
	description?: string;
	allowedGroups: string[];
	level: Level;
	maxAgeMs?: number;
	paths: { path: string; allowedGroups?: string[]; level?: Level }[];
	bypass: string[];
	basicAuth: boolean;
	client?: string;
	userHeader: 'username' | 'uuid';
	hidden: boolean;
	source?: Source;
}

/** A portal tile that only links somewhere. Nothing here is enforced: the page itself is open. */
export interface ResolvedBookmark {
	key: string;
	name: string;
	url: string;
	description?: string;
	icon: string;
	iconUrl?: string;
	category?: string;
	/** Who sees the tile; `*` (the default) is everyone. */
	allowedGroups: string[];
	hidden: boolean;
	source?: Source;
}

export interface ResolvedUpstream extends UpstreamConfig {
	key: string;
	displayName: string;
	resyncAfterMs?: number;
	trust: Level;
	source?: Source;
}

export interface Config {
	dir: string;
	writable: boolean;
	url: string;
	nextUrl?: string;
	previousUrls: string[];
	rpId: string;
	trustedProxies: string[];
	clientIpHeader?: string;
	auth: {
		passkeysOnly: boolean;
		inlineEnrolment: boolean;
		password: { minLength: number; maxLength: number; checkBreached: boolean };
		recoveryCodes: number;
		emailOtp: { login: boolean; asSecondFactor: boolean };
		emailReset: boolean;
		gracePeriodMs: number;
		defaultLevel: Level;
		maxAgeMs: { mfa: number; strong: number };
	};
	admin: { level: Level; sensitiveLevel: Level; sudoWindowMs: number };
	sessions: { idleMs: number; absoluteMs: number };
	branding: {
		name: string;
		hue: number;
		logo?: string;
		css?: string;
		radius?: string;
		spacing?: string;
		font?: string;
		palette: Palette;
	};
	portal: { categories: string[] };
	accounts: { selfDelete: boolean; emailEditable: boolean; auditRetentionMs: number };
	clients: Map<string, ResolvedClient>;
	bookmarks: Map<string, ResolvedBookmark>;
	groups: Map<string, ResolvedGroup>;
	attributes: Map<string, ResolvedAttribute>;
	upstreams: Map<string, ResolvedUpstream>;
	forwardAuth: { domains: { domain: string; host: string }[]; rules: ResolvedRule[] };
	ldap: {
		enabled: boolean;
		baseDn: string;
		dnAttribute: 'uid' | 'entryUUID';
		plain?: { port: number; host: string };
		ldaps?: { port: number; host: string; cert: string; key: string };
	};
	smtp?: RawConfig['merged']['smtp'];
	webhooks: Map<string, WebhookConfig & { key: string }>;
	ops: { updateCheck: boolean; iconFetch: boolean; metrics: boolean };
	sources: Map<string, Source>;
	fileCount: number;
}

const DAY = 86400e3;

export function levelIndex(l: Level): number {
	return LEVELS.indexOf(l);
}
export function maxLevel(...ls: (Level | undefined)[]): Level {
	let best: Level = 'basic';
	for (const l of ls) if (l && levelIndex(l) > levelIndex(best)) best = l;
	return best;
}

function hostOf(u: string): string {
	try {
		return new URL(u).hostname;
	} catch {
		return 'localhost';
	}
}

/** Parent domain for the forward-auth cookie: id.home.example → home.example. */
export function parentDomain(host: string): string {
	const parts = host.split('.');
	if (parts.length <= 2 || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
	return parts.slice(1).join('.');
}

export function resolveConfig(
	raw: RawConfig,
	opts: { devUrl?: string } = {}
): { config: Config; problems: Problem[] } {
	const m = raw.merged;
	const problems: Problem[] = [];
	const src = (id: string) => raw.sources.get(id);
	const err = (id: string, message: string, hint?: string) => {
		const s = src(id);
		problems.push({ file: s?.file, line: s?.line, path: id, message, hint, severity: 'error' });
	};
	const warn = (id: string, message: string, hint?: string) => {
		const s = src(id);
		problems.push({ file: s?.file, line: s?.line, path: id, message, hint, severity: 'warning' });
	};

	const url = (m.server?.url ?? opts.devUrl ?? 'http://localhost:8080').replace(/\/$/, '');
	if (!m.server?.url && !opts.devUrl)
		warn(
			'server',
			'server.url is not set, so idp assumes http://localhost:8080',
			'Set server.url to the public address, e.g. https://id.home.example'
		);

	for (const e of m.server?.trusted_proxies ?? []) {
		const p = proxyEntryProblem(e);
		if (p)
			err(
				'server.trusted_proxies',
				p,
				'Use IPs (172.18.0.5), CIDRs (172.18.0.0/16), `loopback` or `private`'
			);
	}

	const groupKeys = m.groups ? Object.keys(m.groups) : ['admins'];
	const checkGroups = (id: string, list: string[] | undefined, allowStar = false) => {
		for (const g of list ?? []) {
			if (g === '*' && allowStar) continue;
			if (!groupKeys.includes(g)) err(id, `Unknown group "${g}"`, hintFor(g, groupKeys));
		}
	};
	const hintFor = (v: string, opts: string[]) => {
		const c = closest(v, opts);
		return c ? `Did you mean ${c}?` : undefined;
	};

	// Attributes
	const attributes = new Map<string, ResolvedAttribute>();
	for (const [key, a] of Object.entries(m.attributes ?? {})) {
		const claimName = a.claim ?? key;
		if (RESERVED_CLAIMS.has(claimName))
			err(
				`attributes.${key}`,
				`Attribute ${key} would use the standard claim "${claimName}"`,
				'Set claim: to another name'
			);
		if (a.type === 'enum' && !a.values?.length)
			err(`attributes.${key}`, `Enum attribute ${key} needs values:`);
		attributes.set(key, { ...a, key, claimName, source: src(`attributes.${key}`) });
	}
	const attrKeys = [...attributes.keys()];

	// Groups
	const groups = new Map<string, ResolvedGroup>();
	for (const [key, g] of Object.entries(m.groups ?? {}) as [string, GroupConfig][]) {
		const id = `groups.${key}`;
		const perms = g.permissions ?? [];
		const manages: string[] = [];
		const invites: string[] = [];
		const editAttributes: ResolvedGroup['editAttributes'] = [];
		let isAdmin = false;
		for (const p of perms) {
			if (p === 'admin') isAdmin = true;
			else if ('manage_members' in p) manages.push(...p.manage_members);
			else if ('invite' in p) invites.push(...p.invite);
			else if ('edit_attributes' in p) {
				editAttributes.push({
					attributes: p.edit_attributes.attributes,
					usersIn: p.edit_attributes.users_in
				});
				for (const a of p.edit_attributes.attributes)
					if (!attributes.has(a)) err(id, `Unknown attribute "${a}"`, hintFor(a, attrKeys));
				checkGroups(id, p.edit_attributes.users_in);
			}
		}
		checkGroups(id, manages);
		checkGroups(id, invites);
		checkGroups(id, g.requestable_by, true);
		if (g.hidden && g.requestable_by?.length)
			err(id, `${key} is hidden and requestable; people can't ask to join a group they can't see`);
		groups.set(key, {
			key,
			description: g.description,
			permissions: perms,
			isAdmin,
			manages,
			invites,
			editAttributes,
			requestableBy: g.requestable_by ?? [],
			requestExpiryMs: durationMs(g.request_expiry, 14 * DAY),
			leavable: g.leavable ?? false,
			hidden: g.hidden ?? false,
			renamedFrom: g.renamed_from ?? [],
			source: src(id)
		});
	}
	// With no groups declared at all, an implicit `admins` group keeps a fresh install usable.
	if (!m.groups)
		groups.set('admins', {
			key: 'admins',
			description: 'Full admin access',
			permissions: ['admin'],
			isAdmin: true,
			manages: [],
			invites: [],
			editAttributes: [],
			requestableBy: [],
			requestExpiryMs: 14 * DAY,
			leavable: false,
			hidden: true,
			renamedFrom: []
		});
	if (![...groups.values()].some((g) => g.isAdmin))
		problems.push({
			message: 'No group has the admin permission, so nobody could run idp',
			hint: 'Add a group with `permissions: [admin]`',
			severity: 'error',
			...(raw.files[0] ? { file: raw.files[0].rel, line: 1 } : {})
		});

	// Grant graph: G → H when G's members can add people to H. Cycles across groups are
	// rejected; a group managing itself is fine. Groups that can reach admin get a warning.
	const edges = new Map<string, Set<string>>();
	for (const g of groups.values())
		edges.set(g.key, new Set([...g.manages, ...g.invites].filter((h) => h !== g.key)));
	const state = new Map<string, 0 | 1 | 2>();
	const visit = (k: string, stack: string[]): void => {
		state.set(k, 1);
		for (const n of edges.get(k) ?? []) {
			if (state.get(n) === 1) {
				const cyc = [...stack.slice(stack.indexOf(n)), n];
				err(`groups.${k}`, `Groups grant each other in a loop: ${cyc.join(' → ')}`);
			} else if (!state.get(n)) visit(n, [...stack, n]);
		}
		state.set(k, 2);
	};
	for (const k of groups.keys()) if (!state.get(k)) visit(k, [k]);
	for (const g of groups.values()) {
		if (g.isAdmin) continue;
		const seen = new Set<string>();
		const q = [...(edges.get(g.key) ?? [])];
		while (q.length) {
			const n = q.shift()!;
			if (seen.has(n)) continue;
			seen.add(n);
			if (groups.get(n)?.isAdmin) {
				warn(
					`groups.${g.key}`,
					`Members of ${g.key} can effectively make people admins (through ${n})`
				);
				break;
			}
			q.push(...(edges.get(n) ?? []));
		}
	}

	// Clients
	const clients = new Map<string, ResolvedClient>();
	const seenIds = new Map<string, string>();
	const implicitIds: { key: string; ids: string[] }[] = [];
	const defaultLevel = m.auth?.default_level ?? 'basic';
	for (const [key, c] of Object.entries(m.clients ?? {}) as [string, ClientConfig][]) {
		const id = `clients.${key}`;
		const type = c.type ?? 'oidc';
		const cid = c.client_id ?? key;
		const ids = [cid, ...(c.previous_ids ?? [])];
		// A rename keeps the old IDs and the secret working: without client_id, the ID was the
		// old key, and the secret was derived from the first key the client had.
		const renamedFrom = c.renamed_from ?? [];
		const secretId = c.client_id ?? renamedFrom[0] ?? key;
		if (!c.client_id) implicitIds.push({ key, ids: renamedFrom });
		for (const x of ids) {
			const other = seenIds.get(x);
			if (other) err(id, `Client ID "${x}" is also used by ${other}`);
			seenIds.set(x, key);
		}
		checkGroups(id, c.allowed_groups, true);
		const uris = c.redirect_uris ?? [];
		if (type === 'oidc' && !uris.length) err(id, `${key} needs at least one redirect_uris entry`);
		for (const u of [...uris, ...(c.post_logout_redirect_uris ?? [])]) {
			if (/^\s*(javascript|data|vbscript):/i.test(u)) err(id, `Redirect URI "${u}" is not allowed`);
			else if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) err(id, `Redirect URI "${u}" must be absolute`);
		}
		const attrs = c.attributes ?? [];
		if (!attrs.includes('*'))
			for (const a of attrs)
				if (!attributes.has(a)) err(id, `Unknown attribute "${a}"`, hintFor(a, attrKeys));
		const isPublic = c.public ?? c.token_auth_method === 'none';
		clients.set(key, {
			key,
			id: cid,
			ids,
			secretId,
			type,
			name: c.name ?? titleCase(key),
			description: c.description,
			url: c.url,
			redirectUris: uris,
			postLogoutRedirectUris: c.post_logout_redirect_uris ?? (c.url ? [c.url] : []),
			backchannelLogoutUri: c.backchannel_logout_uri,
			public: isPublic,
			secret: c.secret,
			secretPrefix: c.secret_prefix ?? false,
			tokenAuthMethod: isPublic ? 'none' : (c.token_auth_method ?? 'client_secret_basic'),
			scopes: c.scopes ?? ['openid', 'profile', 'email', 'groups'],
			allowedScopes: c.scopes
				? [...new Set(['openid', ...c.scopes])]
				: ['openid', 'profile', 'email', 'groups', 'offline_access'],
			claims: c.claims ?? [],
			groupsClaim: c.groups_claim ?? 'relevant',
			allowedGroups: c.allowed_groups,
			level: c.level ?? defaultLevel,
			maxAgeMs: c.max_age !== undefined ? durationMs(c.max_age, 0) : undefined,
			consent: c.consent ?? true,
			attributes: attrs.includes('*') ? attrKeys : attrs,
			appPasswords: c.app_passwords ?? type === 'ldap',
			appPasswordsAboveBasic: c.allow_app_passwords_above_basic ?? false,
			icon: c.icon ?? key,
			iconUrl: c.icon_url,
			category: c.category,
			launchUrl: c.launch_url ?? c.url,
			hidden: c.hidden ?? false,
			canSee: c.service_account
				? {
						groups: c.service_account.can_see?.groups ?? [],
						attributes: c.service_account.can_see?.attributes ?? []
					}
				: undefined,
			renamedFrom: c.renamed_from ?? [],
			source: src(id)
		});
		if (c.service_account?.can_see?.groups) checkGroups(id, c.service_account.can_see.groups, true);
	}
	// Old keys of renamed clients answer as IDs too, unless something else now uses them.
	for (const { key, ids } of implicitIds)
		for (const x of ids)
			if (!seenIds.has(x) && !clients.has(x)) {
				seenIds.set(x, key);
				clients.get(key)!.ids.push(x);
			}

	// Bookmarks
	const bookmarks = new Map<string, ResolvedBookmark>();
	for (const [key, b] of Object.entries(m.bookmarks ?? {}) as [string, BookmarkConfig][]) {
		const id = `bookmarks.${key}`;
		const allowed = b.allowed_groups ?? ['*'];
		checkGroups(id, allowed, true);
		bookmarks.set(key, {
			key,
			name: b.name ?? titleCase(key),
			url: b.url,
			description: b.description,
			icon: b.icon ?? key,
			iconUrl: b.icon_url,
			category: b.category,
			allowedGroups: allowed,
			hidden: b.hidden ?? false,
			source: src(id)
		});
	}

	const categories = m.portal?.categories ?? [];
	for (const [section, items] of [
		['clients', clients],
		['bookmarks', bookmarks]
	] as const)
		for (const c of items.values())
			if (c.category && categories.length && !categories.includes(c.category))
				warn(
					`${section}.${c.key}`,
					`Category "${c.category}" isn't in portal.categories, so it goes under Other`,
					hintFor(c.category, categories)
				);

	// Upstreams
	const upstreams = new Map<string, ResolvedUpstream>();
	for (const [key, u] of Object.entries(m.upstreams ?? {}) as [string, UpstreamConfig][]) {
		const id = `upstreams.${key}`;
		if (u.type === 'oidc' && !u.issuer) err(id, `OIDC upstream ${key} needs issuer:`);
		if (!u.client_id) warn(id, `Upstream ${key} has no client_id yet, so its button is hidden`);
		checkGroups(id, u.default_groups);
		for (const mp of u.group_sync?.map ?? []) checkGroups(id, [mp.group]);
		upstreams.set(key, {
			...u,
			key,
			displayName: u.name ?? (u.type === 'github' ? 'GitHub' : titleCase(key)),
			resyncAfterMs:
				u.group_sync?.resync_after !== undefined
					? durationMs(u.group_sync.resync_after, DAY)
					: undefined,
			trust: u.trust_level ?? 'basic',
			source: src(id)
		});
	}

	// Forward auth
	const faRaw = (m.forward_auth ?? { domains: [], rules: [] }) as unknown as {
		domains: { domain: string; host?: string }[];
		rules: ForwardAuthRule[];
	};
	const mainHost = hostOf(url);
	const domains = faRaw.domains.length
		? faRaw.domains.map((d) => ({ domain: d.domain.replace(/^\./, ''), host: d.host ?? mainHost }))
		: [{ domain: parentDomain(mainHost), host: mainHost }];
	const rules: ResolvedRule[] = faRaw.rules.map((r) => {
		const id = `forward_auth.${r.host}`;
		checkGroups(id, r.allowed_groups, true);
		for (const p of r.paths ?? []) checkGroups(id, p.allowed_groups, true);
		if (r.client && !clients.has(r.client))
			err(id, `Unknown client "${r.client}"`, hintFor(r.client, [...clients.keys()]));
		if (!domains.some((d) => r.host === d.domain || r.host.endsWith('.' + d.domain)))
			warn(
				id,
				`${r.host} isn't under a forward_auth domain, so it won't see the sign-in cookie`,
				'Add it to forward_auth.domains'
			);
		return {
			host: r.host,
			name: r.name ?? titleCase(r.host.split('.')[0]),
			icon: r.icon ?? r.host.split('.')[0],
			iconUrl: r.icon_url,
			category: r.category,
			description: r.description,
			allowedGroups: r.allowed_groups,
			level: r.level ?? defaultLevel,
			maxAgeMs: r.max_age !== undefined ? durationMs(r.max_age, 0) : undefined,
			paths: (r.paths ?? []).map((p) => ({
				path: p.path,
				allowedGroups: p.allowed_groups,
				level: p.level
			})),
			bypass: r.bypass ?? [],
			basicAuth: r.basic_auth ?? false,
			client: r.client,
			userHeader: r.user_header ?? 'username',
			hidden: r.hidden ?? false,
			source: src(id)
		};
	});

	// Admin levels
	const admin = {
		level: m.admin?.level ?? 'mfa',
		sensitiveLevel: m.admin?.sensitive_level ?? 'strong',
		sudoWindowMs: durationMs(m.admin?.sudo_window, 15 * 60e3)
	};
	if (admin.sensitiveLevel === 'basic')
		err('admin.sensitive_level', "admin.sensitive_level can't be basic", 'Use mfa or strong');
	if (admin.level === 'basic')
		warn('admin.level', 'admin.level is basic, so a single password opens the admin UI');

	// Webhooks
	const webhooks = new Map<string, WebhookConfig & { key: string }>();
	for (const [key, w] of Object.entries(m.webhooks ?? {})) webhooks.set(key, { ...w, key });

	// Branding
	let hue = m.branding?.hue ?? 85;
	if (m.branding?.color) {
		const h = hueFromHex(m.branding.color);
		if (h === undefined) err('branding.color', `Can't read a hue from ${m.branding.color}`);
		else hue = h;
	}
	const ldaps = m.ldap?.listeners?.ldaps;
	const plain = m.ldap?.listeners?.plain;
	const config: Config = {
		dir: raw.dir,
		writable: m.config?.writable ?? false,
		url,
		nextUrl: m.server?.next_url?.replace(/\/$/, ''),
		previousUrls: (m.server?.previous_urls ?? []).map((u) => u.replace(/\/$/, '')),
		rpId: m.auth?.rp_id ?? mainHost,
		trustedProxies: expandProxies(m.server?.trusted_proxies ?? []),
		clientIpHeader: m.server?.client_ip_header,
		auth: {
			passkeysOnly: m.auth?.passkeys_only ?? false,
			inlineEnrolment: m.auth?.inline_enrolment ?? true,
			password: {
				minLength: m.auth?.password?.min_length ?? 12,
				maxLength: m.auth?.password?.max_length ?? 128,
				checkBreached: m.auth?.password?.check_breached ?? false
			},
			recoveryCodes: m.auth?.recovery_codes ?? 10,
			emailOtp: {
				login: m.auth?.email_otp?.login ?? true,
				asSecondFactor: m.auth?.email_otp?.as_second_factor ?? false
			},
			emailReset: m.auth?.email_reset ?? true,
			gracePeriodMs: durationMs(m.auth?.enrolment?.grace_period, 7 * DAY),
			defaultLevel,
			maxAgeMs: {
				mfa: durationMs(m.auth?.levels?.mfa?.max_age, 7 * DAY),
				strong: durationMs(m.auth?.levels?.strong?.max_age, 15 * 60e3)
			}
		},
		admin,
		sessions: {
			idleMs: durationMs(m.sessions?.idle, 14 * DAY),
			absoluteMs: durationMs(m.sessions?.absolute, 90 * DAY)
		},
		branding: {
			name: m.branding?.name ?? 'idp',
			hue,
			logo: m.branding?.logo,
			css: m.branding?.css,
			radius: m.branding?.radius,
			spacing: m.branding?.spacing,
			font: m.branding?.font,
			palette: palette(hue)
		},
		portal: { categories },
		accounts: {
			selfDelete: m.accounts?.self_delete ?? false,
			emailEditable: m.accounts?.email_editable ?? true,
			auditRetentionMs: durationMs(m.accounts?.audit_retention, 365 * DAY)
		},
		clients,
		bookmarks,
		groups,
		attributes,
		upstreams,
		forwardAuth: { domains, rules },
		ldap: {
			enabled: m.ldap?.enabled ?? false,
			baseDn:
				m.ldap?.base_dn ??
				mainHost
					.split('.')
					.map((p) => `dc=${p}`)
					.join(','),
			dnAttribute: m.ldap?.dn_attribute ?? 'uid',
			plain: plain ? { port: plain.port, host: plain.host ?? '0.0.0.0' } : undefined,
			ldaps: ldaps ? { ...ldaps, host: ldaps.host ?? '0.0.0.0' } : undefined
		},
		smtp: m.smtp,
		webhooks,
		ops: {
			updateCheck: m.ops?.update_check ?? true,
			iconFetch: m.ops?.icon_fetch ?? true,
			metrics: m.ops?.metrics ?? true
		},
		sources: raw.sources,
		fileCount: raw.files.length
	};
	return { config, problems };
}

export function titleCase(key: string): string {
	return key
		.split(/[-_.]/)
		.filter(Boolean)
		.map((w) => w[0].toUpperCase() + w.slice(1))
		.join(' ');
}

/** Groups granting admin, directly. */
export function adminGroups(c: Config): string[] {
	return [...c.groups.values()].filter((g) => g.isAdmin).map((g) => g.key);
}
