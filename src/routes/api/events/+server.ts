// Server-Sent Events: invalidations only. The browser refetches through normal endpoints.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { BusEvent } from '#lib/server/bus.ts';

const MAX_PER_USER = 10;

export const GET: RequestHandler = async ({ locals, request }) => {
	const { rt, session } = locals;
	if (!session) error(401, 'Sign in first');
	const userId = session.user.id;
	const sessionId = session.session.id;
	const admin = locals.perms.admin;
	const managed = new Set(locals.perms.manages);
	const counts = rt.feature('sse.counts', () => new Map<string, number>());
	if ((counts.get(userId) ?? 0) >= MAX_PER_USER) error(429, 'Too many open tabs');
	counts.set(userId, (counts.get(userId) ?? 0) + 1);

	let cleanup = () => {};
	const stream = new ReadableStream({
		start(controller) {
			const enc = new TextEncoder();
			const send = (name: string, data: unknown = {}) => {
				try {
					controller.enqueue(enc.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					cleanup();
				}
			};
			const relevant = (e: BusEvent): string | null => {
				switch (e.type) {
					case 'apps-changed':
						return !e.userIds || e.userIds.includes(userId) ? 'apps-changed' : null;
					case 'membership-changed':
						return e.userIds.includes(userId) || admin || e.groups.some((g) => managed.has(g))
							? 'membership-changed'
							: null;
					case 'requests-changed':
						// Everyone: reviewers see the queue change, requesters their own request.
						return 'requests-changed';
					case 'signed-out':
						return e.userId === userId && (!e.sessionIds || e.sessionIds.includes(sessionId))
							? 'signed-out'
							: e.userId === userId || admin
								? 'sessions-changed'
								: null;
					case 'user-changed':
						return e.userId === userId || admin ? 'user-changed' : null;
					case 'security-changed':
						return e.userId === userId || admin ? 'security-changed' : null;
					case 'config-changed':
						return 'config-changed';
					case 'activity':
						return admin ? 'activity' : null;
					case 'email-changed':
						return admin ? 'email-changed' : null;
				}
				return null;
			};
			const unsub = rt.bus.subscribe((e) => {
				const name = relevant(e);
				if (name)
					send(name, e.type === 'activity' ? { type: e.type, action: e.action } : { type: e.type });
			});
			const beat = setInterval(() => {
				try {
					controller.enqueue(enc.encode(`: ping\n\n`));
				} catch {
					cleanup();
				}
			}, 25_000);
			cleanup = () => {
				clearInterval(beat);
				unsub();
				counts.set(userId, Math.max(0, (counts.get(userId) ?? 1) - 1));
				cleanup = () => {};
			};
			request.signal.addEventListener('abort', () => cleanup());
			send('hello', { at: Date.now() });
		},
		cancel() {
			cleanup();
		}
	});
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-store',
			'x-accel-buffering': 'no',
			connection: 'keep-alive'
		}
	});
};
