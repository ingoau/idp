// `idp plan`: what applying the current files would change, compared with what is applied.
import type { Config } from './resolve.ts';

export interface Summary {
	clients: Record<string, string>; // key → stable JSON of the parts that matter
	clientAttrs: Record<string, string[]>;
	/** Missing from summaries saved before bookmarks existed. */
	bookmarks?: Record<string, string>;
	groups: Record<string, string>;
	attributes: Record<string, string>;
	upstreams: Record<string, string>;
	forwardAuth: Record<string, string>;
	settings: string;
}

export interface PlanLine {
	op: '+' | '-' | '~' | '>' | '!';
	kind: string;
	key: string;
	/** For renames ('>'): the old key. */
	from?: string;
	detail?: string;
}

function stable(v: unknown): string {
	return JSON.stringify(v, (_k, val) =>
		val && typeof val === 'object' && !Array.isArray(val)
			? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)))
			: val
	);
}

export function summarize(c: Config): Summary {
	const strip = <T extends object>(o: T) => {
		// Derived fields stay out, so adding one doesn't show every client as changed.
		const {
			source: _s,
			secretId: _i,
			allowedScopes: _a,
			...rest
		} = o as T & { source?: unknown; secretId?: unknown; allowedScopes?: unknown };
		return rest;
	};
	return {
		clients: Object.fromEntries([...c.clients].map(([k, v]) => [k, stable(strip(v))])),
		clientAttrs: Object.fromEntries([...c.clients].map(([k, v]) => [k, v.attributes])),
		bookmarks: Object.fromEntries([...c.bookmarks].map(([k, v]) => [k, stable(strip(v))])),
		groups: Object.fromEntries([...c.groups].map(([k, v]) => [k, stable(strip(v))])),
		attributes: Object.fromEntries([...c.attributes].map(([k, v]) => [k, stable(strip(v))])),
		upstreams: Object.fromEntries([...c.upstreams].map(([k, v]) => [k, stable(strip(v))])),
		forwardAuth: Object.fromEntries(c.forwardAuth.rules.map((r) => [r.host, stable(strip(r))])),
		settings: stable({
			url: c.url,
			auth: c.auth,
			admin: c.admin,
			sessions: c.sessions,
			branding: { ...c.branding, palette: undefined },
			ldap: c.ldap,
			portal: c.portal
		})
	};
}

function diffKeys(prev: Record<string, string>, next: Record<string, string>) {
	const added = Object.keys(next).filter((k) => !(k in prev));
	const removed = Object.keys(prev).filter((k) => !(k in next));
	const changed = Object.keys(next).filter((k) => k in prev && prev[k] !== next[k]);
	return { added, removed, changed };
}

function changedFields(a: string, b: string): string[] {
	const x = JSON.parse(a) as Record<string, unknown>;
	const y = JSON.parse(b) as Record<string, unknown>;
	return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
		(k) => stable(x[k]) !== stable(y[k])
	);
}

export function plan(prev: Summary | undefined, next: Config): PlanLine[] {
	const n = summarize(next);
	const p: Summary = prev ?? {
		clients: {},
		clientAttrs: {},
		bookmarks: {},
		groups: {},
		attributes: {},
		upstreams: {},
		forwardAuth: {},
		settings: n.settings
	};
	const lines: PlanLine[] = [];
	const section = (
		kind: string,
		a: Record<string, string>,
		b: Record<string, string>,
		renames: Map<string, string[]>
	) => {
		const d = diffKeys(a, b);
		for (const k of d.added) {
			// Any of the old names may be what's applied (a rename chain applied in one go, or
			// a summary from before an intermediate rename).
			const from = (renames.get(k) ?? []).filter((f) => d.removed.includes(f));
			if (!from.length) lines.push({ op: '+', kind, key: k });
			for (const f of from) {
				lines.push({ op: '>', kind, key: k, from: f, detail: `renamed from ${f}` });
				d.removed.splice(d.removed.indexOf(f), 1);
			}
		}
		for (const k of d.removed) lines.push({ op: '-', kind, key: k });
		for (const k of d.changed)
			lines.push({ op: '~', kind, key: k, detail: changedFields(a[k], b[k]).join(', ') });
	};
	const renameMap = (m: Map<string, { renamedFrom: string[] }>) => {
		const r = new Map<string, string[]>();
		for (const [k, v] of m) r.set(k, v.renamedFrom);
		return r;
	};
	section('client', p.clients, n.clients, renameMap(next.clients));
	section('group', p.groups, n.groups, renameMap(next.groups));
	section('attribute', p.attributes, n.attributes, new Map());
	section('upstream', p.upstreams, n.upstreams, new Map());
	section('forward auth', p.forwardAuth, n.forwardAuth, new Map());
	section('bookmark', p.bookmarks ?? {}, n.bookmarks ?? {}, new Map());
	if (p.settings !== n.settings)
		lines.push({
			op: '~',
			kind: 'settings',
			key: 'idp',
			detail: changedFields(p.settings, n.settings).join(', ')
		});
	for (const [k, attrs] of Object.entries(n.clientAttrs)) {
		const before = p.clientAttrs[k];
		if (!before) continue;
		const added = attrs.filter((a) => !before.includes(a));
		if (added.length)
			lines.push({ op: '!', kind: 'client', key: k, detail: `now releases ${added.join(', ')}` });
	}
	return lines;
}

export function formatPlan(lines: PlanLine[]): string {
	if (!lines.length) return 'No changes.';
	return lines
		.map((l) => `${l.op} ${l.kind} ${l.key}${l.detail ? ` (${l.detail})` : ''}`)
		.join('\n');
}
