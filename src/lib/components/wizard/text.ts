// Small copy helpers shared by the setup-link, invite and reset pages.

export function expiresText(ms: number): string {
	if (ms < 3600e3) return `in ${Math.max(1, Math.round(ms / 60e3))} minutes`;
	if (ms < 86400e3) {
		const h = Math.round(ms / 3600e3);
		return `in ${h} ${h === 1 ? 'hour' : 'hours'}`;
	}
	const d = Math.round(ms / 86400e3);
	return `in ${d} ${d === 1 ? 'day' : 'days'}`;
}

/** "You’ll get Immich, Jellyfin and 4 more through family." */
export function appsSentence(apps: string[], via: string[]): string {
	if (!apps.length) return '';
	const list =
		apps.length === 1
			? apps[0]
			: apps.length === 2
				? `${apps[0]} and ${apps[1]}`
				: `${apps[0]}, ${apps[1]} and ${apps.length - 2} more`;
	const through = via.length
		? ` through ${via.length === 1 ? via[0] : `${via.slice(0, -1).join(', ')} and ${via.at(-1)}`}`
		: '';
	return `You’ll get ${list}${through}.`;
}

/** The same field hints everywhere someone picks a username or gives an email. */
export const USERNAME_HINT =
	'2–32 lowercase letters, digits, . _ -, starting with a letter. Only an admin can change it later.';
export const EMAIL_HINT = 'For sign-in codes, resets and notices. Optional.';
