// Read model for the admin Config page: files and what they define, recent config events,
// `idp plan` output and the values the writable-mode editors start from. Pure server code.
import type { Runtime } from '../runtime.ts';
import { formatPlan, type PlanLine } from '../config/plan.ts';
import type { Problem } from '../config/load.ts';
import { uiChanged } from './admin-ops.ts';

const SECTION_NOUN: Record<string, [string, string]> = {
	clients: ['client', 'clients'],
	bookmarks: ['bookmark', 'bookmarks'],
	groups: ['group', 'groups'],
	attributes: ['attribute', 'attributes'],
	upstreams: ['upstream', 'upstreams'],
	webhooks: ['webhook', 'webhooks'],
	forward_auth: ['forward-auth rule', 'forward-auth rules']
};

/** "3 clients: immich, jellyfin, navidrome" / "server, branding". */
export function fileDefines(rt: Runtime): Map<string, string> {
	const byFile = new Map<string, Map<string, string[]>>();
	for (const [id, src] of rt.config.sources) {
		const [section, ...rest] = id.split('.');
		const m = byFile.get(src.file) ?? byFile.set(src.file, new Map()).get(src.file)!;
		const list = m.get(section) ?? m.set(section, []).get(section)!;
		if (rest.length) list.push(rest.join('.'));
	}
	const out = new Map<string, string>();
	for (const [file, sections] of byFile) {
		const parts: string[] = [];
		const settings: string[] = [];
		for (const [section, items] of sections) {
			const noun = SECTION_NOUN[section];
			if (noun && items.length) {
				const names = items.slice(0, 3).join(', ') + (items.length > 3 ? ', …' : '');
				parts.push(`${items.length} ${items.length === 1 ? noun[0] : noun[1]}: ${names}`);
			} else if (!noun) settings.push(section);
		}
		out.set(file, [...(settings.length ? [settings.join(', ')] : []), ...parts].join(' · '));
	}
	return out;
}

export interface EventRow {
	id: number;
	at: number;
	ok: boolean;
	files: string[];
	description: string;
}

function describeEvent(ok: boolean, summary: { plan?: PlanLine[]; problems?: Problem[] }): string {
	if (!ok) {
		const errs = (summary.problems ?? []).filter((p) => p.severity === 'error');
		return errs.length
			? `Not applied · ${errs[0].message}${errs.length > 1 ? ` (+${errs.length - 1} more)` : ''}`
			: 'Not applied';
	}
	const plan = summary.plan ?? [];
	if (!plan.length) return 'Applied · no changes to apps, groups or settings';
	const words: Record<string, string> = {
		'+': 'added',
		'-': 'removed',
		'~': 'changed',
		'>': 'renamed',
		'!': 'now releases more'
	};
	return (
		'Applied · ' +
		plan
			.slice(0, 3)
			.map((l) => `${l.kind} ${l.key} ${words[l.op]}`)
			.join(', ') +
		(plan.length > 3 ? ` (+${plan.length - 3} more)` : '')
	);
}

export async function configEvents(rt: Runtime, limit = 8): Promise<EventRow[]> {
	const rows = await rt.db
		.selectFrom('config_events')
		.selectAll()
		.orderBy('at', 'desc')
		.orderBy('id', 'desc')
		.limit(limit)
		.execute();
	return rows.map((r) => {
		let summary: { plan?: PlanLine[]; problems?: Problem[] } = {};
		try {
			summary = JSON.parse(r.summary);
		} catch {
			/* old row */
		}
		let files: string[] = [];
		try {
			files = JSON.parse(r.files);
		} catch {
			/* old row */
		}
		return { id: r.id, at: r.at, ok: !!r.ok, files, description: describeEvent(!!r.ok, summary) };
	});
}

export async function configPage(rt: Runtime) {
	const c = rt.config;
	const defines = fileDefines(rt);
	const changed = uiChanged(rt);
	const files = (rt.configs.raw?.files ?? []).map((f) => ({
		rel: f.rel,
		defines: defines.get(f.rel) ?? '',
		uiChangedAt: changed.get(f.rel) ?? null
	}));
	const plan = await rt.configs.plan();
	const planErrors = plan.problems.filter((p) => p.severity === 'error');
	const rawGroups = (rt.configs.raw?.merged.groups ?? {}) as Record<
		string,
		Record<string, unknown>
	>;
	const latest = rt.configs.latest ?? null;
	return {
		dir: rt.configs.dir,
		writable: c.writable,
		dirWritable: c.writable ? rt.configs.isWritableDir() : true,
		latest: latest && {
			ok: latest.ok,
			at: latest.at,
			files: latest.files,
			errors: latest.problems.filter((p) => p.severity === 'error'),
			warnings: latest.problems.filter((p) => p.severity === 'warning'),
			diffs: latest.diffs,
			plan: latest.plan.map((l) => formatPlan([l]))
		},
		currentWarnings: rt.configs.problems.filter((p) => p.severity === 'warning'),
		files,
		events: await configEvents(rt),
		planText: planErrors.length
			? planErrors
					.map(
						(p) =>
							`! ${p.file ?? ''}${p.line ? `:${p.line}` : ''} ${p.message}${p.hint ? ` (${p.hint})` : ''}`
					)
					.join('\n')
			: formatPlan(plan.lines),
		planOk: !planErrors.length,
		groupKeys: [...c.groups.keys()],
		clients: [...c.clients.values()]
			.filter((cl) => c.sources.has(`clients.${cl.key}`))
			.map((cl) => ({
				key: cl.key,
				name: cl.name,
				level: cl.level,
				allowedGroups: cl.allowedGroups,
				category: cl.category ?? '',
				source: cl.source ?? null
			})),
		groups: [...c.groups.values()]
			.filter((g) => c.sources.has(`groups.${g.key}`))
			.map((g) => ({
				key: g.key,
				description: g.description ?? '',
				requestableBy: g.requestableBy,
				requestExpiry: String(rawGroups[g.key]?.request_expiry ?? ''),
				leavable: g.leavable,
				source: g.source ?? null
			})),
		categories: c.portal.categories,
		migration: !!(c.nextUrl || c.previousUrls.length)
	};
}
