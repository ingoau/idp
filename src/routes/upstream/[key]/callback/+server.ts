// GET /upstream/<key>/callback: the provider sends people back here.
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { addFactors, createSession, revokeSession } from '#lib/server/auth/sessions.ts';
import { setSessionCookie } from '#lib/server/web/signin.ts';
import { audit, type Actor } from '#lib/server/services/audit.ts';
import { exchange, INTERACTION_ERRORS, UpstreamError } from '#lib/server/upstreams/providers.ts';
import { isAllowed, type Identity } from '#lib/server/upstreams/rules.ts';
import {
	groupsFor,
	isLinked,
	linkedElsewhere,
	markSynced,
	resolveAccount,
	syncGroups,
	touchLink,
	upstreamFor
} from '#lib/server/upstreams/service.ts';
import { setResult, takeFlow, type ResultKind } from '#lib/server/upstreams/web.ts';
import type { FactorUse } from '#lib/server/auth/levels.ts';
import { signins } from '#lib/server/metrics.ts';

export const GET: RequestHandler = async ({ locals, params, url, cookies }) => {
	const { rt } = locals;
	const s = locals.session;
	const st = takeFlow(rt, cookies);
	const up = upstreamFor(rt, params.key);
	const result = (
		kind: ResultKind,
		extra: { login?: string | null; ref?: string | null } = {}
	): never => {
		setResult(rt, cookies, {
			k: params.key,
			kind,
			r: st?.r ?? '/',
			login: extra.login ?? null,
			ref: extra.ref ?? undefined
		});
		redirect(303, `/upstream/${params.key}/result`);
	};
	if (!up || !st || st.k !== params.key) {
		// Expired, replayed or opened in another browser: just start over.
		redirect(303, st?.r ? `/signin?return_to=${encodeURIComponent(st.r)}` : '/signin');
	}

	const actorBase = { ip: locals.ip, userAgent: locals.userAgent, via: 'sign-in' as const };
	let id: Identity;
	try {
		id = await exchange(rt, up, url, st);
	} catch (e) {
		const code = e instanceof UpstreamError ? e.code : undefined;
		if (st.resync && code && INTERACTION_ERRORS.has(code)) return result('reconfirm');
		if (code === 'access_denied')
			redirect(303, st.link ? st.r : `/signin?return_to=${encodeURIComponent(st.r)}`, {
				external: true
			});
		rt.log.warn({ err: e, upstream: up.key }, 'upstream sign-in failed');
		const ref = await audit(rt, {
			action: 'upstream.error',
			actor: { id: s?.user.id ?? null, name: s?.user.name ?? null, ...actorBase },
			details: {
				upstream: up.key,
				stage: 'callback',
				code,
				message: e instanceof Error ? e.message : String(e)
			},
			ref: true
		});
		return result('error', { ref });
	}
	const login = id.login ?? id.email;
	const actor: Actor = { id: s?.user.id ?? null, name: s?.user.name ?? login, ...actorBase };
	const failed = async (reason: ResultKind, userId: string | null = null) => {
		signins.inc({ method: 'upstream', result: 'fail' });
		await audit(rt, {
			action: 'signin.failed',
			actor: { ...actor, id: userId ?? actor.id },
			details: { method: 'upstream', upstream: up.key, login, reason }
		});
		return result(reason, { login });
	};

	// Linking from the profile page: confirm first (result page), unless already linked.
	if (st.link) {
		if (!s || s.user.id !== st.uid) redirect(303, `/signin?return_to=${encodeURIComponent(st.r)}`);
		if (!isAllowed(up, id)) return failed('denied', s.user.id);
		if (await linkedElsewhere(rt, up, id, s.user.id)) return failed('conflict', s.user.id);
		const groups = groupsFor(rt, up, id);
		if (await isLinked(rt, up, id, s.user.id)) {
			await syncGroups(rt, up, s.user.id, groups);
			await touchLink(rt, up, id);
			redirect(303, st.r, { external: true });
		}
		setResult(rt, cookies, {
			k: up.key,
			kind: 'link',
			r: st.r,
			login,
			link: {
				subject: id.subject,
				login: id.login,
				email: id.email,
				name: id.name,
				groups,
				uid: s.user.id
			}
		});
		redirect(303, `/upstream/${up.key}/result`);
	}

	// A silent resync for the current session: refresh groups, or end the session.
	if (st.resync && s && s.session.upstream === up.key) {
		const allowed = isAllowed(up, id);
		if (!allowed || !(await isLinked(rt, up, id, s.user.id))) {
			const reason = allowed ? 'conflict' : 'denied';
			await revokeSession(rt, s.session.id, 'upstream access ended');
			await audit(rt, {
				action: 'upstream.resync_failed',
				actor,
				target: { type: 'user', id: s.user.id, name: s.user.name },
				details: { upstream: up.key, login, reason }
			});
			return result(reason, { login });
		}
		await syncGroups(rt, up, s.user.id, groupsFor(rt, up, id));
		await touchLink(rt, up, id);
		await markSynced(rt, s.session.id, up.key);
		redirect(303, st.r, { external: true });
	}

	const r = await resolveAccount(rt, up, id, s?.user.id ?? null, actor);
	if (r.kind !== 'user') return failed(r.kind);
	const user = r.user;
	await syncGroups(rt, up, user.id, groupsFor(rt, up, id));
	await touchLink(rt, up, id);
	const factor: FactorUse = { m: 'upstream', at: Date.now(), upstream: up.key, trust: up.trust };
	if (s && s.user.id === user.id) {
		await addFactors(rt, s.session.id, [factor]);
		await markSynced(rt, s.session.id, up.key);
	} else {
		if (s) await revokeSession(rt, s.session.id, 'switched account');
		const { token } = await createSession(rt, user.id, [factor], {
			ip: locals.ip,
			userAgent: locals.userAgent,
			remember: true,
			upstream: up.key
		});
		setSessionCookie(rt, cookies, token, true);
	}
	await audit(rt, {
		action: 'signin.success',
		actor: { id: user.id, name: user.name, ...actorBase },
		target: { type: 'user', id: user.id, name: user.name },
		details: {
			method: 'upstream',
			upstream: up.key,
			login,
			created: r.created || undefined,
			linked: r.linked || undefined
		}
	});
	redirect(303, st.r, { external: true });
};
