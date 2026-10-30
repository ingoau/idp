// Friendly times for portal lists: "just now", "2 hours ago", "Tuesday", "12 Sep".
// Day boundaries use the viewer's time zone: pass `tz` (the idp_tz cookie, via page data) so
// the server renders the same "today" the browser would. Without it, the runtime's own zone.
const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A usable IANA zone name, or undefined (runtime default). */
export function zone(tz: string | null | undefined): string | undefined {
	if (!tz) return undefined;
	try {
		new Intl.DateTimeFormat('en', { timeZone: tz });
		return tz;
	} catch {
		return undefined;
	}
}

export function ago(ts: number | null | undefined, now = Date.now(), tz?: string | null): string {
	if (!ts) return 'never';
	const d = now - ts;
	if (d < 2 * MIN) return 'just now';
	if (d < HOUR) return `${Math.round(d / MIN)} minutes ago`;
	if (d < 2 * HOUR) return 'an hour ago';
	if (d < DAY) return `${Math.round(d / HOUR)} hours ago`;
	if (d < 2 * DAY) return 'yesterday';
	if (d < 30 * DAY) return `${Math.round(d / DAY)} days ago`;
	return `on ${day(ts, now, tz)}`;
}

/** "today", "yesterday", "Tuesday" (this week), "12 Sep", "12 Sep 2024". */
export function day(ts: number | null | undefined, now = Date.now(), tz?: string | null): string {
	if (!ts) return '';
	const timeZone = zone(tz);
	const key = (t: number) =>
		new Intl.DateTimeFormat('en-CA', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		}).format(t);
	const k = key(ts);
	if (k === key(now)) return 'today';
	if (k === key(now - DAY)) return 'yesterday';
	if (now - ts < 6 * DAY && ts < now)
		return new Date(ts).toLocaleDateString('en-GB', { weekday: 'long', timeZone });
	return new Date(ts).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		timeZone,
		...(k.slice(0, 4) !== key(now).slice(0, 4) ? { year: 'numeric' } : {})
	});
}

/** `day` and `ago` bound to one time zone: `const t = $derived(times(data.tz))`. */
export function times(tz: string | null | undefined) {
	return {
		day: (ts: number | null | undefined, now = Date.now()) => day(ts, now, tz),
		ago: (ts: number | null | undefined, now = Date.now()) => ago(ts, now, tz)
	};
}

/** "expires in 12 days" style. */
export function until(ts: number, now = Date.now()): string {
	const d = ts - now;
	if (d <= 0) return 'expired';
	if (d < HOUR) return `${Math.max(1, Math.round(d / MIN))} minutes`;
	if (d < DAY) return `${Math.round(d / HOUR)} hours`;
	const days = Math.round(d / DAY);
	return `${days} ${days === 1 ? 'day' : 'days'}`;
}
