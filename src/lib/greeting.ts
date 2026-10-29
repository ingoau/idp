// Time-aware greeting. SSR uses the time zone cookie; without it, "Hi, Ingo" until hydration.
export function partOfDay(hour: number) {
	if (hour < 5) return 'Hi';
	if (hour < 12) return 'Good morning';
	if (hour < 18) return 'Good afternoon';
	return 'Good evening';
}

export function hourIn(tz: string | null): number | null {
	if (!tz) return null;
	try {
		return Number(
			new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(
				new Date()
			)
		);
	} catch {
		return null;
	}
}

/** Caveat covers Latin, Cyrillic and Vietnamese; anything else renders in Lexend. */
export function scriptSafe(text: string): boolean {
	// eslint-disable-next-line no-control-regex, no-misleading-character-class -- deliberate code point ranges
	return /^[\u0000-\u024f\u0300-\u036f\u0400-\u04ff\u1e00-\u1eff\u2000-\u206f\s]*$/.test(text);
}

export function greetingFor(name: string, tz: string | null) {
	const first = name.trim().split(/\s+/)[0] ?? name;
	const hour = hourIn(tz);
	return {
		first,
		text: hour === null ? `Hi, ${first}` : `${partOfDay(hour)}, ${first}`,
		script: scriptSafe(first),
		known: hour !== null
	};
}
