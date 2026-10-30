// Live updates: one EventSource per tab; events invalidate `live:<event>` dependencies.
import { invalidate } from '$app/navigation';

let source: EventSource | null = null;
let users = 0;

export function connectLive(onSignedOut?: () => void) {
	users++;
	if (!source && typeof EventSource !== 'undefined') {
		source = new EventSource('/api/events');
		const all = [
			'apps-changed',
			'membership-changed',
			'requests-changed',
			'sessions-changed',
			'user-changed',
			'security-changed',
			'config-changed',
			'activity',
			'email-changed'
		];
		for (const name of all) source.addEventListener(name, () => void invalidate(`live:${name}`));
		// Activity that changes someone (not sign-ins and app traffic) also refreshes what lists
		// people: the admin layout's index and badge depend on `live:people`, not every activity.
		const quiet =
			/^(signin\.|oidc\.error|consent\.|_idp_|client\.secret_revealed|migration\.handoff)/;
		source.addEventListener('activity', (e) => {
			let action = '';
			try {
				action = JSON.parse((e as MessageEvent).data).action ?? '';
			} catch {
				/* older server */
			}
			if (!quiet.test(action)) void invalidate('live:people');
		});
		source.addEventListener('signed-out', () =>
			onSignedOut ? onSignedOut() : location.assign('/signed-out')
		);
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
