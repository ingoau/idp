// Friendly times for portal lists: "just now", "2 hours ago", "Tuesday", "12 Sep".
const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function ago(ts: number | null | undefined, now = Date.now()): string {
	if (!ts) return 'never';
	const d = now - ts;
	if (d < 2 * MIN) return 'just now';
	if (d < HOUR) return `${Math.round(d / MIN)} minutes ago`;
	if (d < 2 * HOUR) return 'an hour ago';
	if (d < DAY) return `${Math.round(d / HOUR)} hours ago`;
	if (d < 2 * DAY) return 'yesterday';
	if (d < 30 * DAY) return `${Math.round(d / DAY)} days ago`;
	return `on ${day(ts, now)}`;
}

/** "today", "yesterday", "Tuesday" (this week), "12 Sep", "12 Sep 2024". */
export function day(ts: number | null | undefined, now = Date.now()): string {
	if (!ts) return '';
	const d = new Date(ts);
	const n = new Date(now);
	if (d.toDateString() === n.toDateString()) return 'today';
	if (new Date(now - DAY).toDateString() === d.toDateString()) return 'yesterday';
	if (now - ts < 6 * DAY && ts < now) return d.toLocaleDateString('en-GB', { weekday: 'long' });
	return d.toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		...(d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {})
	});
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
