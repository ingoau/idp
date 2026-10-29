// Rename or remove one of your own passkeys. Used by the Security page and the sign-in
// enrolment screen (which renames right after creating one).
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireJsonSameOrigin } from '#lib/server/web/guard.ts';
import { removePasskey, renamePasskey } from '#lib/server/auth/passkeys.ts';
import { enrolled } from '#lib/server/auth/enrolment.ts';
import { audit } from '#lib/server/services/audit.ts';
import { mayAddFactor, setupContext } from '#lib/server/web/setup.ts';

export const POST: RequestHandler = async (event) => {
	const { locals, request } = event;
	const { rt } = locals;
	const refused = requireJsonSameOrigin(event);
	if (refused) return refused;
	const body = (await request.json().catch(() => ({}))) as {
		action?: string;
		id?: string;
		name?: string;
	};
	const id = String(body.id ?? '');
	// Renaming also works for someone mid-setup (setup link, no session yet).
	const ctx = locals.session ? { user: locals.session.user } : await setupContext(event);
	if (!ctx) error(401, 'Sign in first');
	const userId = ctx.user.id;
	const key = await rt.db
		.selectFrom('passkeys')
		.select(['id', 'name'])
		.where('id', '=', id)
		.where('user_id', '=', userId)
		.executeTakeFirst();
	if (!key) error(404, 'That passkey isn’t on your account');
	const actor = {
		id: userId,
		name: ctx.user.name,
		ip: locals.ip,
		userAgent: locals.userAgent,
		via: 'portal' as const
	};

	switch (body.action) {
		case 'rename': {
			const name = String(body.name ?? '')
				.trim()
				.replace(/\s+/g, ' ')
				.slice(0, 60);
			if (!name) error(400, 'Give it a name');
			if (name !== key.name) {
				await renamePasskey(rt, userId, id, name);
				await audit(rt, {
					action: 'factor.renamed',
					actor,
					target: { type: 'user', id: userId, name: ctx.user.name },
					details: { factor: 'passkey', from: key.name, to: name }
				});
				rt.bus.publish({ type: 'security-changed', userId });
			}
			return json({ ok: true, name });
		}
		case 'remove': {
			const s = locals.session;
			if (!s) error(401, 'Sign in first');
			if (!(await mayAddFactor(rt, s)))
				return json({ stepup: true, message: 'Confirm it’s you first' }, { status: 403 });
			const e = await enrolled(rt, userId);
			const ways =
				e.passkeysUv +
				e.securityKeys +
				(e.password ? 1 : 0) +
				(e.email ? 1 : 0) +
				e.upstreamTrust.length;
			if (ways <= 1) error(400, 'This is your only way to sign in. Add another passkey first.');
			await removePasskey(rt, userId, id, actor);
			rt.bus.publish({ type: 'security-changed', userId });
			return json({ ok: true });
		}
	}
	error(400, 'Unknown action');
};
