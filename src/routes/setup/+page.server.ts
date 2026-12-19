import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad, RequestEvent } from './$types';
import {
	adminGroupKey,
	appSnippet,
	canWriteConfig,
	checkBootstrap,
	clientKeyFor,
	configuredUrl,
	setWizardClaim,
	useUpBootstrap,
	validateWelcome,
	welcomeYaml,
	wizardAccess,
	wizardClaim,
	writeWelcome,
	type WizardClaim
} from '#lib/server/web/wizard.ts';
import { adminUsers, addMember, getUser, DirectoryError } from '#lib/server/services/directory.ts';
import { createUser, updateUnclaimedUser } from '#lib/server/services/accounts.ts';
import { setSetupCookie } from '#lib/server/web/setup.ts';
import { needsSudo, requireAdminLevel } from '#lib/server/web/guard.ts';
import { audit } from '#lib/server/services/audit.ts';
import { sha256 } from '#lib/server/crypto.ts';
import {
	addItemEdit,
	checkWrites,
	commitWrites,
	ConfigWriteError
} from '#lib/server/config/writer.ts';

type Step = 'welcome' | 'account' | 'checks' | 'app' | 'done';

function stepsFor(full: boolean): { key: Step; label: string }[] {
	return full
		? [
				{ key: 'welcome', label: 'Welcome' },
				{ key: 'account', label: 'Your account' },
				{ key: 'checks', label: 'Checks' },
				{ key: 'app', label: 'First app' },
				{ key: 'done', label: 'Done' }
			]
		: [
				{ key: 'account', label: 'Your account' },
				{ key: 'checks', label: 'Checks' },
				{ key: 'done', label: 'Done' }
			];
}

export const load: PageServerLoad = async (event) => {
	const { rt } = event.locals;
	const c = rt.config;
	const token = event.url.searchParams.get('token');
	if (token) {
		const b = await checkBootstrap(rt, token);
		if (b && !(await adminUsers(rt)).length) {
			const prev = wizardClaim(rt, event);
			const same = prev?.t === token;
			setWizardClaim(rt, event, {
				t: token,
				full: same ? prev.full : !configuredUrl(rt),
				wrote: same ? prev.wrote : false,
				uid: same ? prev.uid : undefined,
				until: b.expires
			});
			// Drop the token from the address bar (and history).
			redirect(303, '/setup');
		}
	}

	const access = await wizardAccess(rt, event);
	if (access.kind !== 'wizard') return { view: access.kind, brandName: c.branding.name };

	const { claim, adminDone } = access;
	const urlSet = !!configuredUrl(rt);
	const steps = stepsFor(claim.full);
	const keys = steps.map((s) => s.key);
	const max: Step = claim.full && !urlSet ? 'welcome' : !adminDone ? 'account' : 'done';
	const fallback: Step = claim.full && !urlSet ? 'welcome' : !adminDone ? 'account' : 'checks';
	let step = (event.url.searchParams.get('step') as Step | null) ?? fallback;
	if (!keys.includes(step)) step = fallback;
	if (keys.indexOf(step) > keys.indexOf(max)) redirect(303, `/setup?step=${max}`);

	const expiresIn = access.bootstrap ? access.bootstrap.expires - Date.now() : null;
	const s = event.locals.session;
	const pending = claim.uid ? await getUser(rt, claim.uid) : undefined;
	const base = {
		view: 'wizard' as const,
		step,
		steps,
		expiresIn,
		adminDone,
		full: claim.full,
		wrote: !!claim.wrote,
		brandName: c.branding.name
	};

	switch (step) {
		case 'welcome':
			return {
				...base,
				welcome: {
					saved: urlSet ? { url: c.url, name: c.branding.name, hue: c.branding.hue } : null,
					canWrite: canWriteConfig(rt),
					writableDir: rt.configs.isWritableDir(),
					hasFiles: c.fileCount > 0,
					name: c.branding.name === 'idp' ? '' : c.branding.name,
					hue: c.branding.hue
				}
			};
		case 'account':
			return {
				...base,
				account: {
					user:
						adminDone && s
							? { username: s.user.username, name: s.user.name, email: s.user.email }
							: pending
								? { username: pending.username, name: pending.name, email: pending.email }
								: null,
					url: c.url,
					// Passkeys are tied to the public address; they can't be made anywhere else.
					moveTo:
						event.url.origin !== c.url && access.bootstrap
							? `${c.url}/setup?token=${encodeURIComponent(claim.t)}`
							: null,
					found: claim.full
						? null
						: {
								files: c.fileCount,
								name: c.branding.name,
								url: c.url,
								apps: c.clients.size + c.forwardAuth.rules.length + c.bookmarks.size,
								groups: c.groups.size,
								upstreams: [...c.upstreams.values()].map((u) => u.displayName)
							}
				}
			};
		case 'checks':
			return { ...base };
		case 'app':
			return {
				...base,
				app: {
					adminGroup: adminGroupKey(rt) ?? 'admins',
					writable: c.writable,
					existing: [...c.clients.keys()]
				}
			};
		case 'done':
			return {
				...base,
				done: {
					firstName: (s?.user.name ?? '').split(' ')[0] || s?.user.username || '',
					apps: c.clients.size + c.forwardAuth.rules.length + c.bookmarks.size,
					dataDir: rt.opts.dataDir,
					keyOrigin: rt.keys.origin
				}
			};
	}
};

async function requireWizard(event: RequestEvent) {
	const access = await wizardAccess(event.locals.rt, event);
	if (access.kind !== 'wizard') redirect(303, '/setup');
	return access;
}

function str(fd: FormData, k: string) {
	return String(fd.get(k) ?? '').trim();
}

export const actions: Actions = {
	welcome: async (event) => {
		const { rt } = event.locals;
		const access = await requireWizard(event);
		const fd = await event.request.formData();
		const v = validateWelcome({ name: fd.get('name'), url: fd.get('url'), hue: fd.get('hue') });
		if (!v.input) return fail(400, { error: v.error, field: v.field });
		if (configuredUrl(rt)) redirect(303, '/setup?step=account');
		if (!canWriteConfig(rt))
			return fail(409, {
				error: 'config.d isn’t empty or writable any more, so save the file yourself.',
				yaml: welcomeYaml(v.input)
			});
		const res = await writeWelcome(rt, v.input);
		if (!res.ok) return fail(400, { error: `That didn’t load: ${res.problems.join('; ')}` });
		const claim: WizardClaim = { ...access.claim, wrote: true };
		setWizardClaim(rt, event, claim);
		await audit(rt, {
			action: 'setup.config_written',
			actor: { id: null, name: 'setup wizard', ip: event.locals.ip, via: 'portal' },
			details: { file: 'idp.yaml', url: v.input.url }
		});
		redirect(303, '/setup?step=account');
	},

	/** Create (or fix) the first admin's account, then let the browser register a passkey for it. */
	account: async (event) => {
		const { rt } = event.locals;
		const access = await requireWizard(event);
		if (access.adminDone) return { ok: true };
		const fd = await event.request.formData();
		const input = {
			username: str(fd, 'username').toLowerCase(),
			name: str(fd, 'name'),
			email: str(fd, 'email') || null
		};
		if (!input.name) return fail(400, { error: 'Add your name', field: 'name' });
		let uid = access.claim.uid;
		try {
			if (uid && (await getUser(rt, uid))) {
				const hasPasskey = await rt.db
					.selectFrom('passkeys')
					.select('id')
					.where('user_id', '=', uid)
					.executeTakeFirst();
				if (!hasPasskey) await updateUnclaimedUser(rt, uid, input);
			} else {
				// No groups yet: admin access is granted only once the passkey exists.
				uid = await createUser(rt, input, {
					actor: { id: null, name: 'setup wizard', ip: event.locals.ip, via: 'portal' },
					source: 'setup'
				});
			}
		} catch (e) {
			if (e instanceof DirectoryError)
				return fail(400, {
					error: e.message,
					field: /email/i.test(e.message) ? 'email' : 'username'
				});
			throw e;
		}
		setWizardClaim(rt, event, { ...access.claim, uid });
		setSetupCookie(rt, event, { userId: uid!, via: 'wizard', b: sha256(access.claim.t) });
		return { ok: true };
	},

	/** After the passkey: make them admin and retire the bootstrap link. */
	finishAccount: async (event) => {
		const { rt } = event.locals;
		const access = await requireWizard(event);
		if (access.adminDone) return { ok: true };
		const uid = access.claim.uid;
		const s = event.locals.session;
		if (!uid || s?.user.id !== uid) return fail(400, { error: 'Create your passkey first' });
		const pk = await rt.db
			.selectFrom('passkeys')
			.select('id')
			.where('user_id', '=', uid)
			.executeTakeFirst();
		if (!pk) return fail(400, { error: 'Create your passkey first' });
		const group = adminGroupKey(rt);
		if (!group)
			return fail(500, {
				error: 'There’s no admin group in your config. Add a group with permissions: [admin].'
			});
		const actor = { id: uid, name: s.user.name, ip: event.locals.ip, via: 'portal' as const };
		await addMember(rt, uid, group, { source: 'setup', actor });
		await useUpBootstrap(rt);
		// From here the wizard is the admin's (for an hour), not the bootstrap link's.
		setWizardClaim(rt, event, { ...access.claim, adminAt: Date.now() });
		await audit(rt, {
			action: 'setup.admin_created',
			actor,
			target: { type: 'user', id: uid, name: s.user.name },
			details: { group }
		});
		return { ok: true };
	},

	/** Writable config only: add the first app's client for them. */
	saveApp: async (event) => {
		const { rt } = event.locals;
		const access = await requireWizard(event);
		if (!access.adminDone) return fail(403, { error: 'Finish your account first' });
		// Once an admin exists this is an admin action like any other: admin level and sudo.
		requireAdminLevel(event);
		if (needsSudo(event)) return fail(403, { sudo: true });
		if (!rt.config.writable)
			return fail(409, { error: 'Config is read-only here. Save the snippet yourself.' });
		const fd = await event.request.formData();
		const key = clientKeyFor(str(fd, 'name'));
		const url = str(fd, 'url');
		if (!key) return fail(400, { error: 'Give the app a name' });
		try {
			new URL(url);
		} catch {
			return fail(400, { error: 'That address doesn’t look right' });
		}
		const snip = appSnippet(rt, key, url);
		try {
			const w = addItemEdit(rt.config, 'clients', key, {
				url: url.replace(/\/+$/, ''),
				redirect_uris: snip.redirectUris,
				allowed_groups: [adminGroupKey(rt) ?? 'admins']
			});
			checkWrites(rt.config, [w], { actorGroups: event.locals.groups });
			commitWrites([w]);
			await rt.configs.reload([w.rel]);
			await audit(rt, {
				action: 'config.client_added',
				actor: {
					id: event.locals.session?.user.id ?? null,
					name: event.locals.session?.user.name ?? null,
					ip: event.locals.ip,
					via: 'admin-ui'
				},
				client: key,
				details: { file: w.rel }
			});
		} catch (e) {
			if (e instanceof ConfigWriteError)
				return fail(400, { error: e.problems[0]?.message ?? e.message });
			throw e;
		}
		return { ok: true, key };
	}
};
