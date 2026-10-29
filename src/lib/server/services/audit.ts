import type { Runtime } from '../runtime.ts';
import { refCode } from '../crypto.ts';
import { emitWebhook } from './webhooks.ts';

export interface Actor {
	id: string | null;
	name: string | null;
	ip?: string | null;
	userAgent?: string | null;
	via?: 'admin-ui' | 'portal' | 'cli' | 'system' | 'sign-in' | 'api' | 'ldap' | 'forward-auth';
}

export const SYSTEM: Actor = { id: null, name: 'system', via: 'system' };

export interface AuditInput {
	action: string;
	actor?: Actor;
	target?: { type: string; id: string; name?: string | null };
	client?: string | null;
	details?: Record<string, unknown>;
	/** Pass an existing reference code (e.g. shown on an error page). */
	ref?: string | boolean;
}

/** Record an audit entry; returns its reference code when one was requested. */
export async function audit(rt: Runtime, input: AuditInput): Promise<string | null> {
	const ref = input.ref === true ? refCode() : typeof input.ref === 'string' ? input.ref : null;
	const a = input.actor ?? SYSTEM;
	await rt.db
		.insertInto('audit')
		.values({
			at: Date.now(),
			ref,
			actor_id: a.id,
			actor_name: a.name,
			action: input.action,
			target_type: input.target?.type ?? null,
			target_id: input.target?.id ?? null,
			target_name: input.target?.name ?? null,
			client_key: input.client ?? null,
			ip: a.ip ?? null,
			user_agent: a.userAgent ?? null,
			via: a.via ?? null,
			details: input.details ? JSON.stringify(input.details) : null
		})
		.execute();
	rt.bus.publish({ type: 'activity', action: input.action });
	const webhookEvent = WEBHOOK_EVENTS[input.action];
	if (webhookEvent)
		emitWebhook(rt, webhookEvent, {
			actor: a.name,
			target: input.target,
			client: input.client,
			...input.details
		}).catch((e) => rt.log.error({ err: e, event: webhookEvent }, 'queueing webhook failed'));
	return ref;
}

/** Audit actions that are also webhook events. */
const WEBHOOK_EVENTS: Record<string, string> = {
	'user.created': 'user.created',
	'user.disabled': 'user.disabled',
	'user.enabled': 'user.enabled',
	'user.deleted': 'user.deleted',
	'group.member_added': 'group.member_added',
	'group.member_removed': 'group.member_removed',
	'group.join_requested': 'group.join_requested',
	'factor.added': 'factor.added',
	'factor.removed': 'factor.removed',
	'signin.success': 'user.signed_in'
};

export async function pruneAudit(rt: Runtime) {
	const cutoff = Date.now() - rt.config.accounts.auditRetentionMs;
	await rt.db.deleteFrom('audit').where('at', '<', cutoff).execute();
}
