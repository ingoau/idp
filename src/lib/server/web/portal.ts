// Data shared by every portal page: nav badges and the enrolment nudge.
import type { ServerLoadEvent } from '@sveltejs/kit';
import { enrolmentState } from '../auth/enrolment.ts';
import { requestsToReview } from '../services/requests.ts';
import { requireUser } from './guard.ts';
import { needsHandoff } from '../migration/index.ts';

export async function portalLayout(event: ServerLoadEvent) {
	const s = requireUser(event);
	const { rt } = event.locals;
	event.depends(
		'live:membership-changed',
		'live:requests-changed',
		'live:security-changed',
		'live:user-changed'
	);
	const [enrol, reqs, notices] = await Promise.all([
		enrolmentState(rt, s.user),
		requestsToReview(rt, event.locals.groups, event.locals.perms.admin),
		rt.db
			.selectFrom('notifications')
			.select(['id', 'kind', 'data', 'created_at'])
			.where('user_id', '=', s.user.id)
			.where('read_at', 'is', null)
			.orderBy('created_at', 'desc')
			.limit(5)
			.execute()
	]);
	return {
		user: {
			id: s.user.id,
			name: s.user.name,
			username: s.user.username,
			avatar: s.user.avatar ? `/avatar/${s.user.id}` : null
		},
		isAdmin: event.locals.perms.admin,
		requestCount: reqs.length,
		nudge: enrol.needed
			? {
					level: enrol.required,
					app: enrol.because?.name ?? null,
					daysLeft: enrol.daysLeft,
					mandatory: enrol.mandatory
				}
			: null,
		handoff: (await needsHandoff(rt, s.user.id, event.url.origin))
			? { newUrl: rt.config.nextUrl ?? rt.config.url }
			: null,
		notices: notices.map((n) => ({
			id: n.id,
			kind: n.kind,
			data: JSON.parse(n.data),
			at: n.created_at
		}))
	};
}
