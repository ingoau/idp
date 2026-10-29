// Live updates: one EventSource per tab; events invalidate `live:<event>` dependencies.
import { invalidate } from '$app/navigation';

let source: EventSource | null = null;
let users = 0;

export function connectLive(onSignedOut?: () => void) {
	users++;
	if (!source && typeof EventSource !== 'undefined') {
		source = new EventSource('/api/events');
		const all = ['apps-changed', 'membership-changed', 'requests-changed', 'sessions-changed', 'user-changed', 'security-changed', 'config-changed', 'activity'];
		for (const name of all) source.addEventListener(name, () => void invalidate(`live:${name}`));
		source.addEventListener('signed-out', () => (onSignedOut ? onSignedOut() : location.assign('/signed-out')));
	}
	return () => {
		users--;
		if (users <= 0) {
			source?.close();
			source = null;
			users = 0;
		}
	};
}
