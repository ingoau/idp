import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { providerName } from '#lib/server/auth/passkeys.ts';
import {
	recoveryStatus,
	removePassword,
	removeTotp,
	revokeAppPassword
} from '#lib/server/auth/factors.ts';
import {
	describeDevice,
	listSessions,
	revokeAllSessions,
	revokeSession
} from '#lib/server/auth/sessions.ts';
import { revokeAllGrants, revokeGrants } from '#lib/server/oidc/backchannel.ts';
import { audit } from '#lib/server/services/audit.ts';
import { inAllowed } from '#lib/server/services/directory.ts';
import { mayAddFactor } from '#lib/server/web/setup.ts';
import { actorOf, requireUser } from '#lib/server/web/guard.ts';
import { requireFactorChange, signInWays } from './factor.server.ts';

export const load: PageServerLoad = async (event) => {
	const s = requireUser(event);
	const add = event.url.searchParams.get('add');
	if (add === 'passkey' || add === 'recovery') {
		// Links like "Save recovery codes instead" carry where to go afterwards.
		const q = new URLSearchParams();
		for (const k of ['return_to', 'next']) {
			const v = event.url.searchParams.get(k);
			if (v) q.set(k, v);
		}
		redirect(303, `/security/${add}${q.size ? `?${q}` : ''}`);
	}
	const { rt, groups } = event.locals;
	event.depends(
		'live:security-changed',
		'live:sessions-changed',
		'live:user-changed',
		'live:config-changed'
	);
	const c = rt.config;
	const uid = s.user.id;
	const [passkeys, totp, recovery, appPasswords, consents, sessions, notices, mayAdd] =
		await Promise.all([
			rt.db
				.selectFrom('passkeys')
				.select(['id', 'name', 'aaguid', 'device_type', 'uv', 'created_at', 'last_used_at'])
				.where('user_id', '=', uid)
				.orderBy('created_at')
				.execute(),
			rt.db.selectFrom('totp').select('created_at').where('user_id', '=', uid).executeTakeFirst(),
			recoveryStatus(rt, uid),
			rt.db
				.selectFrom('app_passwords')
				.select(['id', 'client_key', 'name', 'created_at', 'last_used_at'])
				.where('user_id', '=', uid)
				.orderBy('created_at', 'desc')
				.execute(),
			rt.db
				.selectFrom('consents')
				.selectAll()
				.where('user_id', '=', uid)
				.orderBy('updated_at', 'desc')
				.execute(),
			listSessions(rt, uid),
			rt.db
				.selectFrom('notifications')
				.select(['id', 'kind', 'data', 'created_at'])
				.where('user_id', '=', uid)
				.where('read_at', 'is', null)
				.orderBy('created_at', 'desc')
				.limit(10)
				.execute(),
			mayAddFactor(rt, s)
		]);
	const claimLabel = (k: string) =>
		k === 'name'
			? 'Name'
			: k === 'username'
				? 'username'
				: k === 'email'
					? 'email'
					: k === 'groups'
						? 'groups'
						: (
								c.attributes.get(k.replace(/^attr:/, ''))?.label ?? k.replace(/^attr:/, '')
							).toLowerCase();
	const appPasswordClients = [...c.clients.values()].filter(
		(cl) => cl.appPasswords && (!cl.allowedGroups.length || inAllowed(cl.allowedGroups, groups))
	);

	return {
		passkeys: passkeys.map((p) => ({
			id: p.id,
			name: p.name,
			provider: providerName(p.aaguid),
			synced: p.device_type === 'multiDevice',
			uv: !!p.uv,
			createdAt: p.created_at,
			lastUsedAt: p.last_used_at
		})),
		totp: totp ? { createdAt: totp.created_at } : null,
		recovery,
		password: c.auth.passkeysOnly
			? null
			: { set: !!s.user.password_hash, setAt: s.user.password_set_at },
		appPasswords: appPasswords.map((a) => {
			const cl = c.clients.get(a.client_key);
			return {
				id: a.id,
				name: a.name,
				client: cl ? `${cl.name}${cl.type === 'ldap' ? ' (LDAP)' : ''}` : a.client_key,
				createdAt: a.created_at,
				lastUsedAt: a.last_used_at
			};
		}),
		canMakeAppPasswords: appPasswordClients.length > 0,
		consents: consents
			.filter((x) => c.clients.has(x.client_key))
			.map((x) => {
				const cl = c.clients.get(x.client_key)!;
				const claims: string[] = JSON.parse(x.claims);
				const shown = claims.filter((k) => k !== 'username');
				return {
					client: x.client_key,
					name: cl.name,
					icon: cl.icon,
					iconUrl: cl.iconUrl,
					shares: shown
						.map(claimLabel)
						.map((l, i) => (i === 0 ? l[0].toUpperCase() + l.slice(1) : l))
						.join(', '),
					at: x.updated_at
				};
			}),
		sessions: sessions.map((x) => ({
			id: x.id,
			device: describeDevice(x.user_agent),
			current: x.id === s.session.id,
			lastSeenAt: x.last_seen_at,
			revokedAt: x.revoked_at
		})),
		notices: notices.map((n) => ({
			id: n.id,
			kind: n.kind,
			data: JSON.parse(n.data) as { factor?: string; name?: string },
			at: n.created_at
		})),
		backupPrompt: passkeys.length === 1 && recovery.total === 0 && !s.user.backup_prompt_dismissed,
		mayAdd
	};
};

export const actions: Actions = {
	removeTotp: async (event) => {
		const s = await requireFactorChange(event, '/security');
		await removeTotp(event.locals.rt, s.user.id, actorOf(event));
		event.locals.rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return { done: 'Authenticator app removed' };
	},
	removePassword: async (event) => {
		const s = await requireFactorChange(event, '/security');
		const { rt } = event.locals;
		if (!s.user.password_hash) return fail(400, { error: 'You don’t have a password' });
		if ((await signInWays(rt, s.user.id)) <= 1)
			return fail(400, {
				error: 'Your password is your only way to sign in. Add a passkey first.'
			});
		await removePassword(rt, s.user.id, actorOf(event));
		rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return { done: 'Password removed' };
	},
	revokeAppPassword: async (event) => {
		const s = requireUser(event);
		const id = String((await event.request.formData()).get('id') ?? '');
		await revokeAppPassword(event.locals.rt, s.user.id, id, actorOf(event));
		event.locals.rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return { done: 'App password revoked' };
	},
	removeConsent: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const client = String((await event.request.formData()).get('client') ?? '');
		await rt.db
			.deleteFrom('consents')
			.where('user_id', '=', s.user.id)
			.where('client_key', '=', client)
			.execute();
		await revokeGrants(rt, s.user.id, client);
		await audit(rt, {
			action: 'consent.revoked',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name },
			client
		});
		rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return {
			done: `${rt.config.clients.get(client)?.name ?? 'That app'} will ask again next time`
		};
	},
	signOut: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const id = String((await event.request.formData()).get('id') ?? '');
		const row = await rt.db
			.selectFrom('sessions')
			.select(['user_id', 'user_agent'])
			.where('id', '=', id)
			.executeTakeFirst();
		if (!row || row.user_id !== s.user.id)
			return fail(404, { error: 'That device is already signed out' });
		if (id === s.session.id) return fail(400, { error: 'Use Sign out to sign out of this device' });
		await revokeSession(rt, id, 'signed out from another device');
		await audit(rt, {
			action: 'session.revoked',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name },
			details: { device: describeDevice(row.user_agent) }
		});
		return { done: 'Signed out' };
	},
	signOutOthers: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		const n = await revokeAllSessions(rt, s.user.id, 'signed out everywhere else', {
			except: s.session.id
		});
		// Apps holding refresh tokens could be on any of those devices: they sign in again.
		await revokeAllGrants(rt, s.user.id);
		await audit(rt, {
			action: 'session.revoked_others',
			actor: actorOf(event),
			target: { type: 'user', id: s.user.id, name: s.user.name },
			details: { count: n }
		});
		return {
			done: n
				? `Signed out of ${n} other ${n === 1 ? 'device' : 'devices'}`
				: 'No other devices were signed in'
		};
	},
	dismissBackup: async (event) => {
		const s = requireUser(event);
		await event.locals.rt.db
			.updateTable('users')
			.set({ backup_prompt_dismissed: 1 })
			.where('id', '=', s.user.id)
			.execute();
		return { dismissed: true };
	},
	readNotices: async (event) => {
		const s = requireUser(event);
		const { rt } = event.locals;
		await rt.db
			.updateTable('notifications')
			.set({ read_at: Date.now() })
			.where('user_id', '=', s.user.id)
			.where('read_at', 'is', null)
			.execute();
		rt.bus.publish({ type: 'security-changed', userId: s.user.id });
		return { read: true };
	}
};
