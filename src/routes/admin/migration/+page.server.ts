// Admin → Migration: moving idp to a new address. Who has a passkey for the new address,
// which OIDC clients still talk to the old issuer, setup links and reminders for the rest.
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { actorOf, needsSudo, requireAdmin } from '#lib/server/web/guard.ts';
import {
	clientChecklist,
	migrationInfo,
	migrationUsers,
	reminderLink
} from '#lib/server/migration/index.ts';
import { createSetupLink } from '#lib/server/services/accounts.ts';
import { emailEnabled, sendMail } from '#lib/server/services/email.ts';
import { audit } from '#lib/server/services/audit.ts';

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	event.depends('live:security-changed', 'live:config-changed', 'live:user-changed');
	const { rt } = event.locals;
	const c = rt.config;
	const info = migrationInfo(c);
	const users = await migrationUsers(rt.db, info);
	const clients = await clientChecklist(rt);
	const source =
		c.sources.get('server.next_url') ??
		c.sources.get('server.previous_urls') ??
		c.sources.get('server.url') ??
		null;
	return {
		info: {
			phase: info.phase,
			newUrl: info.newUrl ?? null,
			oldUrls: info.oldUrls,
			newRpId: info.newRpId ?? null,
			oldRpIds: info.oldRpIds
		},
		url: c.url,
		users,
		clients,
		email: emailEnabled(rt),
		source,
		counts: {
			moved: users.filter((u) => u.migrated).length,
			waiting: users.filter((u) => !u.migrated).length,
			passkeyOnly: users.filter((u) => !u.migrated && u.passkeyOnly).length
		}
	};
};

async function targets(event: Parameters<Actions[string]>[0]) {
	const { rt } = event.locals;
	const form = await event.request.formData();
	const ids = form.getAll('id').map(String);
	const users = (await migrationUsers(rt.db, migrationInfo(rt.config))).filter((u) => !u.migrated);
	return { form, users: ids.length ? users.filter((u) => ids.includes(u.id)) : users };
}

export const actions: Actions = {
	/** Setup links for people who haven't moved (all, or the ones ticked). */
	links: async (event) => {
		requireAdmin(event);
		if (needsSudo(event))
			return fail(403, {
				sudo: true,
				reason: 'Setup links let someone add a passkey to these accounts.'
			});
		const { rt } = event.locals;
		const { form, users } = await targets(event);
		if (!users.length) return fail(400, { message: 'Everyone has moved already' });
		const send = form.get('email') === 'true';
		const actor = actorOf(event, 'admin-ui');
		const links = [];
		for (const u of users) {
			const l = await createSetupLink(rt, u.id, { purpose: 'setup', actor, email: send });
			links.push({
				id: u.id,
				username: u.username,
				name: u.name,
				email: u.email,
				url: l.url,
				expiresAt: l.expiresAt,
				emailed: l.emailed
			});
		}
		await audit(rt, {
			action: 'migration.setup_links',
			actor,
			details: { count: links.length, emailed: links.filter((l) => l.emailed).length }
		});
		const emailed = links.filter((l) => l.emailed).length;
		return {
			links,
			message: `${links.length} setup link${links.length === 1 ? '' : 's'} ready${emailed ? `, ${emailed} emailed` : ''}`
		};
	},
	/** "We're moving" emails with a link to the old host's handoff page. */
	remind: async (event) => {
		requireAdmin(event);
		const { rt } = event.locals;
		if (!emailEnabled(rt)) return fail(400, { message: 'Email isn’t set up' });
		const info = migrationInfo(rt.config);
		const link = reminderLink(rt.config);
		if (!info.newUrl || !link) return fail(400, { message: 'Nothing is moving right now' });
		const { users } = await targets(event);
		let sent = 0;
		for (const u of users) {
			if (!u.email) continue;
			const ok = await sendMail(rt, u.email, 'migration-reminder', {
				user: u.name.split(' ')[0],
				newHost: new URL(info.newUrl).host,
				link
			}).catch(() => false);
			if (ok) sent++;
		}
		await audit(rt, {
			action: 'migration.reminders_sent',
			actor: actorOf(event, 'admin-ui'),
			details: { sent, asked: users.length }
		});
		const noEmail = users.filter((u) => !u.email).length;
		return {
			message: `Sent ${sent} reminder${sent === 1 ? '' : 's'}${noEmail ? ` · ${noEmail} without an email address` : ''}`
		};
	}
};
