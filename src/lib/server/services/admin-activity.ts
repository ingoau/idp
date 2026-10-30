// Activity page helpers: URL filters, retention wording, CSV export and webhook deliveries.
import { sql } from 'kysely';
import type { Runtime } from '../runtime.ts';
import type { ActivityFilter, ActivityLine } from './admin-data.ts';

const DAY = 86400e3;

export const PERIODS: Record<string, { label: string; ms?: number }> = {
	'1d': { label: 'Last 24 hours', ms: DAY },
	'7d': { label: 'Last 7 days', ms: 7 * DAY },
	'30d': { label: 'Last 30 days', ms: 30 * DAY },
	all: { label: 'All time' }
};

export function filtersFrom(url: URL): ActivityFilter & { period: string } {
	const q = url.searchParams.get('q')?.trim() || undefined;
	const isRef = !!q && /^[0-9a-f]{4}-?[0-9a-f]{4}$/i.test(q);
	let period = url.searchParams.get('period') ?? '7d';
	if (!PERIODS[period]) period = '7d';
	return {
		q,
		person: url.searchParams.get('person') || undefined,
		app: url.searchParams.get('app') || undefined,
		// A reference code searches everything, whatever the period.
		sinceMs: isRef ? undefined : PERIODS[period].ms,
		before: Number(url.searchParams.get('before')) || undefined,
		period
	};
}

export function retentionText(ms: number): string {
	const days = Math.round(ms / DAY);
	if (days >= 365 && days % 365 === 0) return days === 365 ? '1 year' : `${days / 365} years`;
	if (days >= 30 && days % 30 === 0) return days === 30 ? '1 month' : `${days / 30} months`;
	return days === 1 ? '1 day' : `${days} days`;
}

export function cell(v: unknown): string {
	let s = v === null || v === undefined ? '' : String(v);
	// Spreadsheets run cells that start like a formula; a leading ' keeps them as text.
	if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function activityCsv(lines: ActivityLine[]): string {
	const head = ['at', 'ref', 'action', 'title', 'actor', 'target', 'app', 'ip', 'via', 'details'];
	const rows = lines.map((l) =>
		[
			new Date(l.at).toISOString(),
			l.ref,
			l.action,
			l.title,
			l.actorName,
			l.targetName,
			l.client,
			l.ip,
			l.via,
			JSON.stringify(l.details)
		]
			.map(cell)
			.join(',')
	);
	return [head.join(','), ...rows].join('\r\n') + '\r\n';
}

export async function webhookDeliveries(rt: Runtime, status?: string) {
	let q = rt.db
		.selectFrom('webhook_deliveries')
		.selectAll()
		.orderBy('created_at', 'desc')
		.limit(200);
	// "Retrying" is a pending delivery that has already failed at least once.
	if (status === 'failed' || status === 'delivered') q = q.where('status', '=', status);
	else if (status === 'pending') q = q.where('status', '=', 'pending').where('attempts', '=', 0);
	else if (status === 'retrying') q = q.where('status', '=', 'pending').where('attempts', '>', 0);
	const rows = await q.execute();
	const counts = await rt.db
		.selectFrom('webhook_deliveries')
		.select([
			sql<string>`case when status = 'pending' and attempts > 0 then 'retrying' else status end`.as(
				'status'
			),
			rt.db.fn.countAll<number>().as('n')
		])
		.groupBy(sql`1`)
		.execute();
	return {
		rows: rows.map((r) => ({
			id: r.id,
			webhook: r.webhook,
			event: r.event,
			status: r.status === 'pending' && r.attempts > 0 ? 'retrying' : r.status,
			attempts: r.attempts,
			lastStatus: r.last_status,
			lastError: r.last_error,
			createdAt: r.created_at,
			deliveredAt: r.delivered_at,
			nextAttemptAt: r.next_attempt_at,
			payload: prettyJson(r.payload)
		})),
		counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) as Record<string, number>
	};
}

function prettyJson(s: string): string {
	try {
		return JSON.stringify(JSON.parse(s), null, 2);
	} catch {
		return s;
	}
}
