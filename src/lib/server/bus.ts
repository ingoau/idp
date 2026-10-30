// In-process event bus. Events are invalidations: SSE streams forward them to browsers,
// which refetch through normal endpoints, and the forward-auth cache drops entries.
import { EventEmitter } from 'node:events';

export type BusEvent =
	| { type: 'apps-changed'; userIds?: string[] } // undefined = everyone
	| { type: 'membership-changed'; userIds: string[]; groups: string[] }
	| { type: 'signed-out'; userId: string; sessionIds?: string[] }
	| { type: 'user-changed'; userId: string }
	| { type: 'requests-changed'; groups: string[] }
	| { type: 'config-changed'; ok: boolean }
	| { type: 'activity'; action: string }
	| { type: 'security-changed'; userId: string }
	/** A session's factors changed (step-up, a new passkey): the forward-auth cache drops it. */
	| { type: 'session-changed'; userId: string; sessionId: string }
	| { type: 'email-changed' }; // the outbox changed (admins)

export class Bus extends EventEmitter {
	constructor() {
		super();
		this.setMaxListeners(10_000);
	}
	publish(e: BusEvent) {
		this.emit('event', e);
	}
	subscribe(fn: (e: BusEvent) => void): () => void {
		this.on('event', fn);
		return () => this.off('event', fn);
	}
}
