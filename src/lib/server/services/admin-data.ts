// Read models for the admin UI: people with what they can reach, the "Needs you" queue,
// stats and plain-language activity lines. Pure server code (no SvelteKit imports).
import type { Runtime } from '../runtime.ts';
import type { AuditRow, User } from '../db/schema.ts';
import type { Level } from '../config/schema.ts';
import { levelIndex } from '../config/resolve.ts';
import { capability, levelOptions, type Enrolled } from '../auth/levels.ts';
import {
	allApps,
	appAllowed,
	DirectoryError,
	managersOf,
	requiredLevel,
	type App
} from './directory.ts';
import { describeDevice } from '../auth/sessions.ts';

const DAY = 86400e3;

export interface PersonRow {
	id: string;
	username: string;
	name: string;
	email: string | null;
	avatar: string | null;
	groups: string[];
	admin: boolean;
	capable: Level | null;
	required: Level;
	requiredBecause: string | null;
	methods: string;
	lastSeen: number | null;
	createdAt: number;
	disabled: boolean;
	invited: boolean;
	linkSent: boolean;
	needsSetup: boolean;
	graceEndsAt: number | null;
	graceOver: boolean;
}

interface FactorIndex {
	passkeys: Map<string, { uv: number; total: number }>;
	totp: Set<string>;
	upstream: Map<string, string[]>;
	groups: Map<string, string[]>;
	links: Set<string>;
}

async function factorIndex(rt: Runtime, userId?: string): Promise<FactorIndex> {
	const [pk, totp, up, mem, links] = await Promise.all([
		// Aggregated in SQL: one row per person, not one per passkey.
		rt.db
			.selectFrom('passkeys')
			.select((eb) => [
				'user_id',
				eb.fn.countAll<number>().as('total'),
				eb.fn.sum<number>('uv').as('uv')
			])
			.groupBy('user_id')
			.$if(!!userId, (q) => q.where('user_id', '=', userId!))
			.execute(),
		rt.db
			.selectFrom('totp')
			.select('user_id')
			.$if(!!userId, (q) => q.where('user_id', '=', userId!))
			.execute(),
		rt.db
			.selectFrom('upstream_links')
			.select(['user_id', 'upstream'])
			.$if(!!userId, (q) => q.where('user_id', '=', userId!))
			.execute(),
		rt.db
			.selectFrom('memberships')
			.select(['user_id', 'group_key'])
			.$if(!!userId, (q) => q.where('user_id', '=', userId!))
			.execute(),
		rt.db
			.selectFrom('setup_links')
			.select('user_id')
			.distinct()
			.where('used_at', 'is', null)
			.where('revoked_at', 'is', null)
			.where('expires_at', '>', Date.now())
			.$if(!!userId, (q) => q.where('user_id', '=', userId!))
			.execute()
	]);
	const idx: FactorIndex = {
		passkeys: new Map(
			pk.map((p) => [p.user_id, { uv: Number(p.uv ?? 0), total: Number(p.total) }])
		),
		totp: new Set(totp.map((t) => t.user_id)),
		upstream: new Map(),
		groups: new Map(),
		links: new Set(links.map((l) => l.user_id))
	};
	for (const u of up)
		(idx.upstream.get(u.user_id) ?? idx.upstream.set(u.user_id, []).get(u.user_id)!).push(
			u.upstream
		);
	for (const m of mem)
		if (rt.config.groups.has(m.group_key))
			(idx.groups.get(m.user_id) ?? idx.groups.set(m.user_id, []).get(m.user_id)!).push(
				m.group_key
			);
	return idx;
}

function enrolledFrom(rt: Runtime, u: User, idx: FactorIndex): Enrolled {
	const c = rt.config;
	const keys = idx.passkeys.get(u.id) ?? { uv: 0, total: 0 };
	return {
		passkeysUv: keys.uv,
		securityKeys: keys.total - keys.uv,
		password: !!u.password_hash && !c.auth.passkeysOnly,
		totp: idx.totp.has(u.id),
		email: !!(
			u.email &&
			u.email_verified &&
			c.smtp &&
			c.auth.emailOtp.login &&
			!c.auth.passkeysOnly
		),
		upstreamTrust: (idx.upstream.get(u.id) ?? [])
			.map((k) => c.upstreams.get(k)?.trust)
			.filter(Boolean) as Level[]
	};
}

/** "Passkey ×2", "Password + app", "GitHub", "Nothing yet". */
export function methodsText(rt: Runtime, e: Enrolled, upstreams: string[]): string {
	const parts: string[] = [];
	const keys = e.passkeysUv + e.securityKeys;
	if (keys) parts.push(keys > 1 ? `Passkey ×${keys}` : 'Passkey');
	if (e.password) parts.push(e.totp ? 'Password + app' : 'Password');
	else if (e.totp) parts.push('Authenticator app');
	for (const u of upstreams) parts.push(rt.config.upstreams.get(u)?.displayName ?? u);
	return parts.join(', ') || 'Nothing yet';
}

function personRow(rt: Runtime, u: User, idx: FactorIndex): PersonRow {
	const c = rt.config;
	const groups = idx.groups.get(u.id) ?? [];
	const e = enrolledFrom(rt, u, idx);
	const capable = capability(e, levelOptions(c));
	const { level: required, because } = requiredLevel(c, groups);
	const needsSetup = !u.disabled_at && (!capable || levelIndex(capable) < levelIndex(required));
	const since = needsSetup ? (u.enrol_required_since ?? Date.now()) : null;
	const graceEndsAt =
		since === null ? null : Math.max(since + c.auth.gracePeriodMs, u.grace_until ?? 0);
	return {
		id: u.id,
		username: u.username,
		name: u.name,
		email: u.email,
		avatar: u.avatar ? `/avatar/${u.id}` : null,
		groups,
		admin: groups.some((g) => c.groups.get(g)?.isAdmin),
		capable,
		required,
		requiredBecause: because?.name ?? null,
		methods: methodsText(rt, e, idx.upstream.get(u.id) ?? []),
		lastSeen: u.last_seen_at,
		createdAt: u.created_at,
		disabled: !!u.disabled_at,
		invited: !!u.invited,
		linkSent: idx.links.has(u.id),
		needsSetup: needsSetup && !u.invited,
		graceEndsAt,
		graceOver: needsSetup && !u.invited && graceEndsAt !== null && graceEndsAt <= Date.now()
	};
}

/** Activity that doesn't change anyone's row (sign-ins and app traffic). */
export const QUIET_ACTIVITY =
	/^(signin\.|oidc\.error|consent\.|_idp_|client\.secret_revealed|migration\.handoff)/;

const PEOPLE_TTL = 60e3;

function peopleCache(rt: Runtime) {
	return rt.feature('admin.people', () => {
		const cache = { at: 0, rows: null as Promise<PersonRow[]> | null };
		// Admin pages and the layout read this on every navigation and live refresh; only
		// changes to people, memberships, factors or config make it stale.
		rt.bus.subscribe((e) => {
			if (e.type !== 'activity' || !QUIET_ACTIVITY.test(e.action)) cache.rows = null;
		});
		return cache;
	});
}

export function dropPeopleCache(rt: Runtime) {
	peopleCache(rt).rows = null;
}

export async function peopleList(
	rt: Runtime,
	opts: { fresh?: boolean } = {}
): Promise<PersonRow[]> {
	const cache = peopleCache(rt);
	if (!opts.fresh && cache.rows && Date.now() - cache.at < PEOPLE_TTL) return cache.rows;
	const rows = (async () => {
		const [users, idx] = await Promise.all([
			rt.db.selectFrom('users').selectAll().orderBy('name').execute(),
			factorIndex(rt)
		]);
		return users.map((u) => personRow(rt, u, idx));
	})();
	cache.rows = rows;
	cache.at = Date.now();
	rows.catch(() => {
		if (cache.rows === rows) cache.rows = null;
	});
	return rows;
}

export async function personRowFor(rt: Runtime, u: User): Promise<PersonRow> {
	return personRow(rt, u, await factorIndex(rt, u.id));
}

/** Whether someone can already sign in (any password, passkey, authenticator or linked account). */
export async function hasSignInMethod(rt: Runtime, userId: string): Promise<boolean> {
	const u = await rt.db
		.selectFrom('users')
		.select('password_hash')
		.where('id', '=', userId)
		.executeTakeFirst();
	if (u?.password_hash) return true;
	const idx = await factorIndex(rt, userId);
	return !!idx.passkeys.get(userId)?.total || idx.totp.has(userId) || idx.upstream.has(userId);
}

/** A join request that can still be decided: pending and not expired. */
export async function openRequest(rt: Runtime, id: string) {
	const r = await rt.db
		.selectFrom('join_requests')
		.select(['id', 'group_key', 'user_id', 'status', 'expires_at'])
		.where('id', '=', id)
		.executeTakeFirst();
	if (!r || r.status !== 'pending') throw new DirectoryError('That request was already handled');
	if (r.expires_at <= Date.now())
		throw new DirectoryError('That request has expired. They can ask again.');
	return r;
}

// Needs you ------------------------------------------------------------------

export interface NeedsItem {
	kind: 'request' | 'help' | 'redirect';
	id: string;
	userId?: string;
	userName?: string;
	username?: string;
	group?: string;
	client?: string;
	clientName?: string;
	uri?: string;
	count?: number;
	sameSite?: boolean;
	ref?: string;
	at: number;
	detail: string;
}

export async function needsYou(rt: Runtime, people?: PersonRow[]): Promise<NeedsItem[]> {
	const c = rt.config;
	const out: NeedsItem[] = [];
	const reqs = await rt.db
		.selectFrom('join_requests')
		.innerJoin('users', 'users.id', 'join_requests.user_id')
		.select([
			'join_requests.id',
			'join_requests.group_key',
			'join_requests.created_at',
			'users.id as user_id',
			'users.name',
			'users.username'
		])
		.where('join_requests.status', '=', 'pending')
		.where('join_requests.expires_at', '>', Date.now())
		.orderBy('join_requests.created_at', 'desc')
		.execute();
	const noManagers = new Map<string, boolean>();
	for (const r of reqs) {
		if (!c.groups.has(r.group_key)) continue;
		if (!noManagers.has(r.group_key))
			noManagers.set(r.group_key, (await managersOf(rt, r.group_key)).length === 0);
		if (!noManagers.get(r.group_key)) continue;
		out.push({
			kind: 'request',
			id: r.id,
			userId: r.user_id,
			userName: r.name,
			username: r.username,
			group: r.group_key,
			at: r.created_at,
			detail: `${r.group_key} has no managers, so it comes to you`
		});
	}
	const help = await rt.db
		.selectFrom('help_requests')
		.innerJoin('users', 'users.id', 'help_requests.user_id')
		.select([
			'help_requests.id',
			'help_requests.created_at',
			'users.id as user_id',
			'users.name',
			'users.username'
		])
		.where('help_requests.resolved_at', 'is', null)
		.where('users.disabled_at', 'is', null)
		.execute();
	people ??= await peopleList(rt);
	const byId = new Map(people.map((p) => [p.id, p]));
	const seen = new Set<string>();
	for (const h of help) {
		const p = byId.get(h.user_id);
		if (p && !p.needsSetup) continue;
		seen.add(h.user_id);
		out.push({
			kind: 'help',
			id: h.id,
			userId: h.user_id,
			userName: h.name,
			username: h.username,
			at: h.created_at,
			detail: `Pressed “I can’t do this right now”${p?.requiredBecause ? ` · needed for ${p.requiredBecause}` : ''}`
		});
	}
	for (const p of people) {
		if (!p.graceOver || seen.has(p.id)) continue;
		out.push({
			kind: 'help',
			id: `grace:${p.id}`,
			userId: p.id,
			userName: p.name,
			username: p.username,
			at: p.graceEndsAt ?? Date.now(),
			detail: `Grace period ended ${ago(p.graceEndsAt!)}${p.requiredBecause ? ` · needed for ${p.requiredBecause}` : ''}`
		});
	}
	const blocks = await rt.db
		.selectFrom('redirect_blocks')
		.selectAll()
		.where('resolved_at', 'is', null)
		.orderBy('last_at', 'desc')
		.execute();
	for (const b of blocks) {
		const cl = c.clients.get(b.client_key);
		if (cl?.redirectUris.includes(b.uri)) continue;
		out.push({
			kind: 'redirect',
			id: String(b.id),
			client: b.client_key,
			clientName: cl?.name ?? b.client_key,
			uri: b.uri,
			count: b.count,
			sameSite: !!b.same_site,
			ref: b.ref,
			at: b.last_at,
			detail: `${b.count}× ${b.last_at > Date.now() - DAY ? 'today' : 'recently'} · ref ${b.ref} · ${b.same_site ? 'same site, different path' : 'different site'}`
		});
	}
	return out;
}

export function ago(at: number, now = Date.now()): string {
	const d = now - at;
	if (d < 0) {
		const f = -d;
		if (f < 3600e3) return `in ${Math.max(1, Math.round(f / 60e3))} min`;
		if (f < DAY) return `in ${Math.round(f / 3600e3)} hours`;
		return `in ${Math.round(f / DAY)} days`;
	}
	if (d < 60e3) return 'just now';
	if (d < 3600e3) return `${Math.round(d / 60e3)} min ago`;
	if (d < DAY) return `${Math.round(d / 3600e3)} hours ago`;
	if (d < 2 * DAY) return 'yesterday';
	return `${Math.round(d / DAY)} days ago`;
}

// Stats ------------------------------------------------------------------------

/** Midnight today in `tz` (an IANA zone from the browser), else in the server's zone. */
export function startOfToday(tz?: string | null, now = Date.now()): number {
	let timeZone: string | undefined;
	try {
		timeZone = tz
			? new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone
			: undefined;
	} catch {
		timeZone = undefined;
	}
	if (!timeZone) {
		const d = new Date(now);
		d.setHours(0, 0, 0, 0);
		return d.getTime();
	}
	const p = Object.fromEntries(
		new Intl.DateTimeFormat('en-GB', {
			timeZone,
			hourCycle: 'h23',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		})
			.formatToParts(now)
			.map((x) => [x.type, Number(x.value)])
	) as Record<string, number>;
	return now - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - (now % 1000);
}

export async function overviewStats(rt: Runtime, people: PersonRow[], tz?: string | null) {
	const c = rt.config;
	const startOfDay = new Date(startOfToday(tz));
	const today = await rt.db
		.selectFrom('audit')
		.select(['actor_id', 'client_key'])
		.where('action', '=', 'signin.success')
		.where('at', '>=', startOfDay.getTime())
		.execute();
	const apps = allApps(c);
	const groups = [...c.groups.values()];
	const synced = await rt.db
		.selectFrom('memberships')
		.select('group_key')
		.where('source', '=', 'upstream')
		.distinct()
		.execute();
	return {
		people: people.length,
		invited: people.filter((p) => p.invited).length,
		needsSetup: people.filter((p) => p.needsSetup).length,
		signedInToday: new Set(today.map((t) => t.actor_id).filter(Boolean)).size,
		appsToday: new Set(today.map((t) => t.client_key).filter(Boolean)).size,
		apps: apps.length,
		oidc: apps.filter((a) => a.kind === 'oidc').length,
		forwardAuth: apps.filter((a) => a.kind === 'forward-auth').length,
		ldap: apps.filter((a) => a.kind === 'ldap').length,
		bookmarks: apps.filter((a) => a.kind === 'bookmark').length,
		groups: groups.length,
		synced: synced.filter((s) => c.groups.has(s.group_key)).length
	};
}

// Apps -----------------------------------------------------------------------------

export function appSummary(app: App) {
	return {
		key: app.key,
		kind: app.kind,
		name: app.name,
		icon: app.icon,
		iconUrl: app.iconUrl,
		category: app.category ?? null,
		level: app.level,
		allowed: appAllowed(app),
		hidden: app.hidden,
		source: app.client?.source ?? app.rule?.source ?? app.bookmark?.source ?? null
	};
}

/** Clients mentioned in the latest applied config change ("Changed" mark). */
export function changedInLatest(rt: Runtime): Set<string> {
	const l = rt.configs.latest;
	const out = new Set<string>();
	if (!l?.ok) return out;
	const prefix: Record<string, string> = { client: '', 'forward auth': 'fa:', bookmark: 'bm:' };
	for (const p of l.plan) if (Object.hasOwn(prefix, p.kind)) out.add(prefix[p.kind] + p.key);
	return out;
}

// Activity -------------------------------------------------------------------------

export interface ActivityLine {
	id: number;
	at: number;
	ref: string | null;
	action: string;
	title: string;
	sub: string;
	actorId: string | null;
	actorName: string | null;
	targetId: string | null;
	targetName: string | null;
	client: string | null;
	details: Record<string, unknown>;
	ip: string | null;
	device: string | null;
	via: string | null;
}

const first = (n: string | null | undefined) => (n ?? 'Someone').split(' ')[0];

export function describe(rt: Runtime, r: AuditRow): ActivityLine {
	const c = rt.config;
	const d = (r.details ? JSON.parse(r.details) : {}) as Record<string, unknown>;
	const app = r.client_key ? (c.clients.get(r.client_key)?.name ?? r.client_key) : null;
	// Nobody signed in did it: show "System" / "CLI" the way they read in a sentence.
	const actor = !r.actor_name
		? 'System'
		: r.actor_name === 'system'
			? 'System'
			: r.actor_name.replace(/^cli\b/, 'CLI');
	const target = r.target_name ?? (d.username as string | undefined) ?? 'someone';
	const viaText =
		r.via === 'admin-ui'
			? 'Admin UI'
			: r.via === 'cli'
				? 'CLI'
				: r.via === 'portal'
					? 'Portal'
					: null;
	const device = r.user_agent ? describeDevice(r.user_agent) : null;
	let title: string;
	let sub = '';
	switch (r.action) {
		case 'signin.success':
			title = app ? `${first(actor)} signed in to ${app}` : `${first(actor)} signed in`;
			sub = [
				Array.isArray(d.methods)
					? [...new Set(d.methods as string[])].join(' + ')
					: (d.method as string | undefined),
				device,
				r.ip
			]
				.filter(Boolean)
				.join(' · ');
			break;
		case 'signin.failed':
			title = `Sign-in failed for ${d.login ?? actor}`;
			sub = [d.reason as string | undefined, r.ip].filter(Boolean).join(' · ');
			break;
		case 'signout':
			title = `${first(actor)} signed out`;
			break;
		case 'group.member_added':
			title = `${first(actor)} added ${first(target)} to ${d.group}`;
			sub = [viaText, d.source && d.source !== 'manual' ? `via ${d.source}` : null]
				.filter(Boolean)
				.join(' · ');
			if (r.actor_id && r.actor_id === r.target_id) title = `${first(target)} joined ${d.group}`;
			if (!r.actor_id) title = `${first(target)} was added to ${d.group}`;
			break;
		case 'group.member_removed':
			title =
				r.actor_id === r.target_id
					? `${first(target)} left ${d.group}`
					: `${first(actor)} removed ${first(target)} from ${d.group}`;
			sub = viaText ?? '';
			break;
		case 'group.join_requested':
			title = `${first(target)} asked to join ${d.group}`;
			break;
		case 'group.join_denied':
			title = `${first(actor)} turned down a request to join ${d.group}`;
			break;
		case 'user.created':
			title = `${first(actor)} invited ${target}`;
			sub = (d.groups as string[] | undefined)?.join(', ') ?? '';
			if (d.source && d.source !== 'invite' && d.source !== 'admin')
				title = `${target} was created (${d.source})`;
			break;
		case 'user.disabled':
			title = `${target} was turned off`;
			sub = `by ${first(actor)}`;
			break;
		case 'user.enabled':
			title = `${target} was turned back on`;
			sub = `by ${first(actor)}`;
			break;
		case 'user.deleted':
			title = `${target} was deleted`;
			sub = `by ${first(actor)}`;
			break;
		case 'user.renamed':
			title = `${first(actor)} renamed @${d.from} to @${d.to}`;
			break;
		case 'user.mfa_reset':
			title = `${first(actor)} reset ${first(target)}’s sign-in methods`;
			break;
		case 'user.grace_extended':
			title = `${first(actor)} gave ${first(target)} ${d.days} more days`;
			break;
		case 'user.signed_out_everywhere':
			title = `${first(actor)} signed ${first(target)} out everywhere`;
			sub = `${d.sessions ?? 0} sessions`;
			break;
		case 'user.attribute_changed':
			title = `${first(actor)} changed ${d.attribute} for ${first(target === 'someone' ? null : target)}`;
			break;
		case 'setup_link.used':
			title = `${first(actor)} used a ${d.purpose === 'reset' ? 'reset' : 'setup'} link`;
			break;
		case 'setup_link.created':
			title = `${first(actor)} made a ${d.purpose === 'reset' ? 'reset' : 'setup'} link for ${first(target)}`;
			break;
		case 'invite.created':
			title = `${first(actor)} made an invite link`;
			sub = ((d.groups as string[]) ?? []).join(', ');
			break;
		case 'invite.revoked':
			title = `${first(actor)} revoked an invite link`;
			break;
		case 'factor.added':
			title = `${first(target === 'someone' ? actor : target)} added ${factorName(d.factor) ?? 'a sign-in method'}`;
			break;
		case 'factor.removed':
			title = `${first(target === 'someone' ? actor : target)} removed ${factorName(d.factor) ?? 'a sign-in method'}`;
			break;
		case 'factor.recovery_used':
			title = `${first(actor)} used a recovery code`;
			break;
		case 'enrolment.skipped':
			title = `${first(actor)} skipped passkey setup`;
			sub = d.days_left !== undefined ? `${d.days_left} days left` : '';
			break;
		case 'enrolment.help_requested':
			title = `${first(actor)} can’t set up a passkey right now`;
			sub = 'Asked for help';
			break;
		case 'consent.granted':
			title = `${first(actor)} allowed ${app ?? 'an app'}`;
			break;
		case 'oidc.redirect_blocked':
			title = `System blocked a redirect for ${app ?? 'an app'}`;
			sub = `ref ${r.ref ?? ''}`;
			break;
		case 'oidc.error':
		case 'server.error':
			title = `Something went wrong${app ? ` in ${app}` : ''}`;
			sub = [r.ref ? `ref ${r.ref}` : null, d.message as string | undefined]
				.filter(Boolean)
				.join(' · ');
			break;
		case 'admin.unlocked':
			title = `${first(actor)} unlocked admin actions`;
			sub = 'passkey check';
			break;
		case 'client.secret_rotated':
			title = `${first(actor)} rotated the ${app ?? d.client} secret`;
			sub = `now generation ${d.generation}`;
			break;
		case 'client.secret_revealed':
			title = `${first(actor)} revealed the ${app ?? d.client} secret`;
			break;
		case 'client.redirect_allowed':
			title = `${first(actor)} allowed a new address for ${app ?? d.client}`;
			sub = String(d.uri ?? '');
			break;
		case 'config.edited':
			title = `${first(actor)} edited ${d.id ?? 'config'}`;
			sub = [d.file, d.path].filter(Boolean).join(' · ');
			break;
		case 'config.reloaded':
			title = `${first(actor)} reloaded config`;
			break;
		default:
			title = `${actor} · ${r.action.replace(/[._]/g, ' ')}`;
			// Don't repeat the name when someone acted on themselves.
			sub = r.target_name && r.target_name !== r.actor_name ? r.target_name : '';
	}
	return {
		id: r.id,
		at: r.at,
		ref: r.ref,
		action: r.action,
		title,
		sub,
		actorId: r.actor_id,
		actorName: r.actor_name,
		targetId: r.target_id,
		targetName: r.target_name,
		client: r.client_key,
		details: d,
		ip: r.ip,
		device,
		via: r.via
	};
}

export interface ActivityFilter {
	q?: string;
	person?: string;
	app?: string;
	sinceMs?: number;
	limit?: number;
	before?: number;
}

export async function activity(rt: Runtime, f: ActivityFilter = {}): Promise<ActivityLine[]> {
	let q = rt.db.selectFrom('audit').selectAll().orderBy('at', 'desc').orderBy('id', 'desc');
	if (f.person)
		q = q.where((eb) => eb.or([eb('actor_id', '=', f.person!), eb('target_id', '=', f.person!)]));
	if (f.app) q = q.where('client_key', '=', f.app);
	if (f.sinceMs) q = q.where('at', '>=', Date.now() - f.sinceMs);
	if (f.before) q = q.where('id', '<', f.before);
	const text = f.q?.trim();
	if (text) {
		const ref = /^[0-9a-f]{4}-?[0-9a-f]{4}$/i.test(text)
			? text.toUpperCase().replace(/^(.{4})-?(.{4})$/, '$1-$2')
			: null;
		if (ref) q = q.where('ref', '=', ref);
		else {
			const like = `%${text.replace(/[%_]/g, '')}%`;
			q = q.where((eb) =>
				eb.or([
					eb('action', 'like', like),
					eb('actor_name', 'like', like),
					eb('target_name', 'like', like),
					eb('client_key', 'like', like),
					eb('details', 'like', like),
					eb('ref', 'like', like)
				])
			);
		}
	}
	const rows = await q.limit(f.limit ?? 100).execute();
	return rows.map((r) => describe(rt, r));
}

/** The group's managers (names) and whether it gets members from an upstream. */
/** Group cards for the admin list; `only` limits it to one group (the detail page). */
export async function groupSummaries(rt: Runtime, only?: string) {
	const c = rt.config;
	const groups = [...c.groups.values()].filter((g) => !only || g.key === only);
	// Everyone in a group that manages another group, fetched once (not once per group).
	const managing = [...c.groups.values()].filter((g) => g.manages.length).map((g) => g.key);
	const managerRows = managing.length
		? await rt.db
				.selectFrom('memberships')
				.innerJoin('users', 'users.id', 'memberships.user_id')
				.select(['memberships.group_key', 'users.id', 'users.name'])
				.where('memberships.group_key', 'in', managing)
				.where('users.disabled_at', 'is', null)
				.execute()
		: [];
	const managersOfGroup = (key: string) => {
		const by = new Set(
			[...c.groups.values()].filter((g) => g.manages.includes(key)).map((g) => g.key)
		);
		const seen = new Map<string, { id: string; name: string }>();
		for (const m of managerRows)
			if (by.has(m.group_key) && !seen.has(m.id)) seen.set(m.id, { id: m.id, name: m.name });
		return [...seen.values()];
	};
	const counts = await rt.db
		.selectFrom('memberships')
		.innerJoin('users', 'users.id', 'memberships.user_id')
		.select(['group_key', rt.db.fn.countAll<number>().as('n')])
		.where('users.disabled_at', 'is', null)
		.groupBy('group_key')
		.execute();
	const upstream = await rt.db
		.selectFrom('memberships')
		.select(['group_key', 'upstream'])
		.where('source', '=', 'upstream')
		.distinct()
		.execute();
	const pending = await rt.db
		.selectFrom('join_requests')
		.select(['group_key', rt.db.fn.countAll<number>().as('n')])
		.where('status', '=', 'pending')
		.where('expires_at', '>', Date.now())
		.groupBy('group_key')
		.execute();
	const apps = allApps(c);
	const out = [];
	for (const g of groups) {
		const managers = managersOfGroup(g.key);
		const opens = g.isAdmin ? [] : apps.filter((a) => appAllowed(a).includes(g.key));
		const ups = upstream.filter((u) => u.group_key === g.key && u.upstream).map((u) => u.upstream!);
		out.push({
			key: g.key,
			description: g.description ?? null,
			isAdmin: g.isAdmin,
			hidden: g.hidden,
			requestable: g.requestableBy.length > 0,
			requestableBy: g.requestableBy,
			members: Number(counts.find((x) => x.group_key === g.key)?.n ?? 0),
			pending: Number(pending.find((x) => x.group_key === g.key)?.n ?? 0),
			managers: managers.map((m) => ({ id: m.id, name: m.name })),
			opens: opens.map((a) => ({
				key: a.key,
				name: a.name,
				icon: a.icon,
				iconUrl: a.iconUrl,
				level: a.level,
				kind: a.kind
			})),
			synced: [...new Set(ups)].map((u) => c.upstreams.get(u)?.displayName ?? u),
			source: g.source ?? null
		});
	}
	return out;
}

export { requiredLevel };

function factorName(f: unknown): string | null {
	switch (f) {
		case 'passkey':
			return 'a passkey';
		case 'totp':
			return 'an authenticator app';
		case 'password':
			return 'a password';
		case 'recovery_codes':
			return 'recovery codes';
		case 'app_password':
			return 'an app password';
		default:
			return typeof f === 'string' ? f.replace(/_/g, ' ') : null;
	}
}
