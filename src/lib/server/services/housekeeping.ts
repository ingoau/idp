// Retention: hourly pruning of rows that only matter for a while. Each step runs on its own,
// so one failing (say, SQLITE_BUSY) doesn't stop the rest.
import type { Runtime } from '../runtime.ts';
import { pruneRedirectBlocks } from '../oidc/redirects.ts';
import { BODY_CLEARED } from './email.ts';

const DAY = 86400e3;

export const RETENTION = {
	webhookDeliveries: 30 * DAY,
	emailOutbox: 30 * DAY,
	setupLinks: 30 * DAY,
	invites: 90 * DAY,
	handoffs: DAY,
	readNotifications: 90 * DAY,
	notifications: 365 * DAY,
	configEvents: 180 * DAY,
	configEventsKeep: 100,
	decidedRequests: 90 * DAY
};

export async function pruneRetained(rt: Runtime, now = Date.now()) {
	const db = rt.db;
	const steps: [string, () => Promise<unknown>][] = [
		// Sign-ins to apps whose idp session is gone (no FK: sessions are deleted on their own).
		[
			'client_logins',
			() =>
				db
					.deleteFrom('client_logins')
					.where('session_id', 'not in', db.selectFrom('sessions').select('id'))
					.execute()
		],
		[
			'email_outbox',
			() =>
				db
					.deleteFrom('email_outbox')
					.where('status', 'in', ['sent', 'expired', 'failed'])
					.where('created_at', '<', now - RETENTION.emailOutbox)
					.execute()
		],
		[
			// Belt and braces: a sensitive body never outlives its delivery.
			'email_outbox bodies',
			() =>
				db
					.updateTable('email_outbox')
					.set(BODY_CLEARED)
					.where('sensitive', '=', 1)
					.where('status', 'in', ['sent', 'expired', 'failed'])
					.where((eb) => eb.or([eb('text', 'is not', null), eb('subject', '!=', '')]))
					.execute()
		],
		[
			'webhook_deliveries',
			() =>
				db
					.deleteFrom('webhook_deliveries')
					.where('status', 'in', ['delivered', 'failed'])
					.where('created_at', '<', now - RETENTION.webhookDeliveries)
					.execute()
		],
		[
			'setup_links',
			() =>
				db
					.deleteFrom('setup_links')
					.where('expires_at', '<', now - RETENTION.setupLinks)
					.execute()
		],
		[
			'invites',
			() =>
				db
					.deleteFrom('invites')
					.where((eb) =>
						eb.or([
							eb('expires_at', '<', now - RETENTION.invites),
							eb('revoked_at', '<', now - RETENTION.invites)
						])
					)
					.execute()
		],
		[
			'handoffs',
			() =>
				db
					.deleteFrom('handoffs')
					.where('expires_at', '<', now - RETENTION.handoffs)
					.execute()
		],
		[
			'notifications',
			() =>
				db
					.deleteFrom('notifications')
					.where((eb) =>
						eb.or([
							eb('read_at', '<', now - RETENTION.readNotifications),
							eb('created_at', '<', now - RETENTION.notifications)
						])
					)
					.execute()
		],
		[
			'config_events',
			() =>
				db
					.deleteFrom('config_events')
					.where('at', '<', now - RETENTION.configEvents)
					.where(
						'id',
						'not in',
						db
							.selectFrom('config_events')
							.select('id')
							.orderBy('id', 'desc')
							.limit(RETENTION.configEventsKeep)
					)
					.execute()
		],
		[
			'join_requests',
			() =>
				db
					.deleteFrom('join_requests')
					.where('status', '!=', 'pending')
					.where((eb) =>
						eb.or([
							eb('decided_at', '<', now - RETENTION.decidedRequests),
							eb.and([
								eb('decided_at', 'is', null),
								eb('expires_at', '<', now - RETENTION.decidedRequests)
							])
						])
					)
					.execute()
		],
		[
			'help_requests',
			() =>
				db
					.deleteFrom('help_requests')
					.where('resolved_at', '<', now - RETENTION.decidedRequests)
					.execute()
		],
		['redirect_blocks', () => pruneRedirectBlocks(rt, now)]
	];
	for (const [name, run] of steps) {
		try {
			await run();
		} catch (e) {
			rt.log.error({ err: e, table: name }, 'pruning failed');
		}
	}
}
