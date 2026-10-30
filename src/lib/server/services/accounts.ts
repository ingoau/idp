// Account lifecycle: invites and setup links, admin-created users, disable/delete, renames,
// MFA resets and "sign out everywhere".
import type { Runtime } from '../runtime.ts';
import { linkToken, randomId, sha256 } from '../crypto.ts';
import { audit, type Actor } from './audit.ts';
import { addMember, getUser, validateUsername, DirectoryError } from './directory.ts';
import { revokeAllSessions } from '../auth/sessions.ts';
import { sendMail } from './email.ts';
import { updateEnrolmentRequirement } from '../auth/enrolment.ts';

const DAY = 86400e3;

export function setupUrl(rt: Runtime, token: string) {
	return `${rt.config.url}/setup/${token}`;
}

export async function createSetupLink(
	rt: Runtime,
	userId: string,
	opts: {
		purpose?: 'setup' | 'reset' | 'recover' | 'import';
		ttlMs?: number;
		actor?: Actor;
		email?: boolean;
	}
): Promise<{ url: string; expiresAt: number; emailed: boolean }> {
	const token = linkToken();
	const purpose = opts.purpose ?? 'setup';
	const ttl = opts.ttlMs ?? (purpose === 'reset' ? 30 * 60e3 : 7 * DAY);
	const now = Date.now();
	// Older unused links of the same purpose stop working.
	await rt.db
		.updateTable('setup_links')
		.set({ revoked_at: now })
		.where('user_id', '=', userId)
		.where('purpose', '=', purpose)
		.where('used_at', 'is', null)
		.where('revoked_at', 'is', null)
		.execute();
	await rt.db
		.insertInto('setup_links')
		.values({
			id: randomId(9),
			token_hash: sha256(token),
			user_id: userId,
			purpose,
			created_by: opts.actor?.id ?? null,
			created_at: now,
			expires_at: now + ttl,
			used_at: null,
			revoked_at: null
		})
		.execute();
	const url = setupUrl(rt, token);
	const user = await getUser(rt, userId);
	await audit(rt, {
		action: `setup_link.created`,
		actor: opts.actor,
		target: { type: 'user', id: userId, name: user?.name },
		details: { purpose }
	});
	let emailed = false;
	if (opts.email && user && emailForLinks(user) && rt.config.smtp) {
		const tpl = purpose === 'reset' ? 'reset' : user.invited ? 'invite' : 'setup-link';
		emailed = await sendMail(
			rt,
			emailForLinks(user)!,
			tpl,
			{
				user: user.name.split(' ')[0],
				inviter: opts.actor?.name?.split(' ')[0] ?? 'Your admin',
				link: url,
				expires: purpose === 'reset' ? 'in 30 minutes' : `in ${Math.round(ttl / DAY)} days`
			},
			{ expiresAt: now + ttl }
		).catch(() => false);
	}
	return { url, expiresAt: now + ttl, emailed };
}

/**
 * The address a setup or reset link may be emailed to: a verified one, or one an admin
 * entered for someone who has never signed in (nobody else could have set it). A self-set,
 * unverified address could be anyone's, so the admin copies the link instead.
 */
export function emailForLinks(user: {
	email: string | null;
	email_verified: number;
	last_seen_at: number | null;
	created_by: string | null;
}): string | null {
	if (!user.email) return null;
	if (user.email_verified) return user.email;
	return user.last_seen_at === null && user.created_by !== null ? user.email : null;
}

export async function findSetupLink(rt: Runtime, token: string) {
	const row = await rt.db
		.selectFrom('setup_links')
		.selectAll()
		.where('token_hash', '=', sha256(token))
		.executeTakeFirst();
	if (!row || row.used_at || row.revoked_at || row.expires_at < Date.now()) return null;
	return row;
}

export interface NewUserInput {
	username: string;
	name: string;
	email?: string | null;
	groups?: string[];
	attributes?: Record<string, unknown>;
}

export async function createUser(
	rt: Runtime,
	input: NewUserInput,
	opts: { actor?: Actor; invited?: boolean; source?: string } = {}
) {
	const username = input.username.trim().toLowerCase();
	const bad = validateUsername(username);
	if (bad) throw new DirectoryError(bad);
	const email = input.email?.trim().toLowerCase() || null;
	if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
		throw new DirectoryError('That email doesn’t look right');
	const taken = await rt.db
		.selectFrom('users')
		.select(['username', 'email'])
		.where((eb) =>
			eb.or([eb('username', '=', username), ...(email ? [eb('email', '=', email)] : [])])
		)
		.executeTakeFirst();
	if (taken)
		throw new DirectoryError(
			taken.username === username
				? `@${username} is taken`
				: `${email} is already on another account`
		);
	const id = crypto.randomUUID();
	await rt.db
		.insertInto('users')
		.values({
			id,
			username,
			name: input.name.trim() || username,
			email,
			email_verified: 0,
			avatar: null,
			password_hash: null,
			password_set_at: null,
			created_at: Date.now(),
			created_by: opts.actor?.id ?? null,
			disabled_at: null,
			disabled_by: null,
			last_seen_at: null,
			enrol_required_since: null,
			grace_until: null,
			backup_prompt_dismissed: 0,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: opts.invited ? 1 : 0
		})
		.execute();
	await audit(rt, {
		action: 'user.created',
		actor: opts.actor,
		target: { type: 'user', id, name: input.name },
		details: { username, groups: input.groups ?? [], source: opts.source ?? 'admin' }
	});
	for (const g of input.groups ?? [])
		await addMember(rt, id, g, { source: opts.source ?? 'invite', actor: opts.actor });
	return id;
}

/** "Invite someone": creates the account and a one-time setup link. */
export async function inviteUser(
	rt: Runtime,
	input: NewUserInput,
	actor: Actor,
	opts: { email?: boolean } = {}
) {
	const id = await createUser(rt, input, { actor, invited: true, source: 'invite' });
	const link = await createSetupLink(rt, id, {
		purpose: 'setup',
		actor,
		email: opts.email ?? true
	});
	return { id, ...link };
}

// Multi-use invite links ("join with this link"), where people pick their own username.

export async function createInvite(
	rt: Runtime,
	groups: string[],
	opts: { actor?: Actor; maxUses?: number; ttlMs?: number; note?: string }
) {
	const token = linkToken();
	const now = Date.now();
	const id = randomId(9);
	await rt.db
		.insertInto('invites')
		.values({
			id,
			token_hash: sha256(token),
			created_by: opts.actor?.id ?? null,
			created_at: now,
			expires_at: now + (opts.ttlMs ?? 7 * DAY),
			max_uses: opts.maxUses ?? 1,
			uses: 0,
			revoked_at: null,
			groups: JSON.stringify(groups),
			note: opts.note ?? null
		})
		.execute();
	await audit(rt, {
		action: 'invite.created',
		actor: opts.actor,
		details: { groups, max_uses: opts.maxUses ?? 1 }
	});
	return { id, url: `${rt.config.url}/join/${token}`, expiresAt: now + (opts.ttlMs ?? 7 * DAY) };
}

export async function findInvite(rt: Runtime, token: string) {
	const row = await rt.db
		.selectFrom('invites')
		.selectAll()
		.where('token_hash', '=', sha256(token))
		.executeTakeFirst();
	if (!row || row.revoked_at || row.expires_at < Date.now() || row.uses >= row.max_uses)
		return null;
	return row;
}

/** Redeem an invite link: target groups are re-checked against config now. */
export async function redeemInvite(
	rt: Runtime,
	token: string,
	input: { username: string; name: string; email?: string | null }
) {
	const inv = await findInvite(rt, token);
	if (!inv) throw new DirectoryError('This invite has expired or been used up');
	// Claim a use atomically first, so parallel redemptions can't go past max_uses.
	if (!(await claimInviteUse(rt, inv.id)))
		throw new DirectoryError('This invite has expired or been used up');
	const groups = (JSON.parse(inv.groups) as string[]).filter((g) => rt.config.groups.has(g));
	const creator = inv.created_by ? await getUser(rt, inv.created_by) : undefined;
	const actor: Actor = { id: inv.created_by, name: creator?.name ?? null, via: 'portal' };
	try {
		return await createUser(rt, { ...input, groups }, { actor, source: 'invite' });
	} catch (e) {
		// Username taken etc.: the use goes back.
		await rt.db
			.updateTable('invites')
			.set((eb) => ({ uses: eb('uses', '-', 1) }))
			.where('id', '=', inv.id)
			.where('uses', '>', 0)
			.execute();
		throw e;
	}
}

/** One use of an invite, if it still has one (conditional UPDATE: safe under races). */
export async function claimInviteUse(rt: Runtime, inviteId: string): Promise<boolean> {
	const res = await rt.db
		.updateTable('invites')
		.set((eb) => ({ uses: eb('uses', '+', 1) }))
		.where('id', '=', inviteId)
		.where((eb) => eb('uses', '<', eb.ref('max_uses')))
		.where('revoked_at', 'is', null)
		.where('expires_at', '>', Date.now())
		.executeTakeFirst();
	return Number(res.numUpdatedRows) > 0;
}

export async function revokeInvite(rt: Runtime, id: string, actor: Actor) {
	await rt.db.updateTable('invites').set({ revoked_at: Date.now() }).where('id', '=', id).execute();
	await audit(rt, { action: 'invite.revoked', actor, details: { id } });
}

// Admin actions -------------------------------------------------------------

export async function disableUser(rt: Runtime, userId: string, actor: Actor) {
	if (actor.id === userId) throw new DirectoryError('You can’t turn off your own account');
	await rt.db
		.updateTable('users')
		.set({ disabled_at: Date.now(), disabled_by: actor.id })
		.where('id', '=', userId)
		.execute();
	await revokeAllSessions(rt, userId, `admin:${actor.name ?? 'admin'}`, { by: actor.id });
	// Refresh tokens (offline access) outlive sessions; they go too.
	const { revokeAllGrants } = await import('../oidc/backchannel.ts');
	await revokeAllGrants(rt, userId);
	const u = await getUser(rt, userId);
	await audit(rt, {
		action: 'user.disabled',
		actor,
		target: { type: 'user', id: userId, name: u?.name }
	});
	rt.bus.publish({ type: 'user-changed', userId });
}

export async function enableUser(rt: Runtime, userId: string, actor: Actor) {
	await rt.db
		.updateTable('users')
		.set({ disabled_at: null, disabled_by: null })
		.where('id', '=', userId)
		.execute();
	const u = await getUser(rt, userId);
	await audit(rt, {
		action: 'user.enabled',
		actor,
		target: { type: 'user', id: userId, name: u?.name }
	});
	rt.bus.publish({ type: 'user-changed', userId });
}

export async function deleteUser(rt: Runtime, userId: string, actor: Actor) {
	const u = await getUser(rt, userId);
	if (!u) return;
	// Checked up front so a refusal changes nothing.
	const { isLastAdmin, userGroups } = await import('./directory.ts');
	if (await isLastAdmin(rt, userId))
		throw new DirectoryError(`${u.name} is the last admin, so nobody could run idp`);
	const groups = await userGroups(rt, userId);
	await revokeAllSessions(rt, userId, 'deleted');
	const { revokeAllGrants } = await import('../oidc/backchannel.ts');
	await revokeAllGrants(rt, userId);
	// One statement: memberships, factors, sessions and the rest go with it (ON DELETE CASCADE).
	await rt.db.transaction().execute(async (tx) => {
		await tx.deleteFrom('client_logins').where('user_id', '=', userId).execute();
		await tx.deleteFrom('users').where('id', '=', userId).execute();
	});
	await audit(rt, {
		action: 'user.deleted',
		actor,
		target: { type: 'user', id: userId, name: u.name },
		details: { username: u.username, groups }
	});
	rt.bus.publish({ type: 'user-changed', userId });
	if (groups.length) rt.bus.publish({ type: 'membership-changed', userIds: [userId], groups });
}

export async function renameUser(rt: Runtime, userId: string, username: string, actor: Actor) {
	const next = username.trim().toLowerCase();
	const bad = validateUsername(next);
	if (bad) throw new DirectoryError(bad);
	const taken = await rt.db
		.selectFrom('users')
		.select('id')
		.where('username', '=', next)
		.where('id', '!=', userId)
		.executeTakeFirst();
	if (taken) throw new DirectoryError(`@${next} is taken`);
	const u = await getUser(rt, userId);
	await rt.db.updateTable('users').set({ username: next }).where('id', '=', userId).execute();
	await audit(rt, {
		action: 'user.renamed',
		actor,
		target: { type: 'user', id: userId, name: u?.name },
		details: { from: u?.username, to: next }
	});
	rt.bus.publish({ type: 'user-changed', userId });
}

/** Apps that key on the username and may see a "new" user after a rename. */
export function renameWarnings(rt: Runtime): string[] {
	const out: string[] = [];
	for (const r of rt.config.forwardAuth.rules) if (r.userHeader === 'username') out.push(r.name);
	for (const c of rt.config.clients.values())
		if (c.type === 'ldap' && rt.config.ldap.dnAttribute === 'uid') out.push(c.name);
	return out;
}

export async function resetMfa(rt: Runtime, userId: string, actor: Actor) {
	await rt.db.deleteFrom('passkeys').where('user_id', '=', userId).execute();
	await rt.db.deleteFrom('totp').where('user_id', '=', userId).execute();
	await rt.db.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
	await revokeAllSessions(rt, userId, `admin:${actor.name ?? 'admin'}`, { by: actor.id });
	// Refresh tokens outlive sessions: an MFA reset ends those too.
	const { revokeAllGrants } = await import('../oidc/backchannel.ts');
	await revokeAllGrants(rt, userId);
	await updateEnrolmentRequirement(rt, userId);
	const u = await getUser(rt, userId);
	await audit(rt, {
		action: 'user.mfa_reset',
		actor,
		target: { type: 'user', id: userId, name: u?.name }
	});
}

export async function signOutEverywhere(rt: Runtime, userId: string, actor: Actor) {
	const n = await revokeAllSessions(rt, userId, `admin:${actor.name ?? 'admin'}`, { by: actor.id });
	// "Everywhere" includes apps holding refresh tokens (offline access).
	const { revokeAllGrants } = await import('../oidc/backchannel.ts');
	await revokeAllGrants(rt, userId);
	const u = await getUser(rt, userId);
	await audit(rt, {
		action: 'user.signed_out_everywhere',
		actor,
		target: { type: 'user', id: userId, name: u?.name },
		details: { sessions: n }
	});
	return n;
}

export async function extendGrace(rt: Runtime, userId: string, days: number, actor: Actor) {
	const until = Date.now() + days * DAY;
	await rt.db.updateTable('users').set({ grace_until: until }).where('id', '=', userId).execute();
	await rt.db
		.updateTable('help_requests')
		.set({ resolved_at: Date.now(), resolved_by: actor.id })
		.where('user_id', '=', userId)
		.where('resolved_at', 'is', null)
		.execute();
	const u = await getUser(rt, userId);
	await audit(rt, {
		action: 'user.grace_extended',
		actor,
		target: { type: 'user', id: userId, name: u?.name },
		details: { days }
	});
}

/**
 * An account that was just created for someone mid-signup (wizard, invite) but has no way to
 * sign in yet: let them fix their details and try the passkey again without "username taken".
 * Returns false when the account already has a sign-in method (then it's not theirs to edit).
 */
export async function updateUnclaimedUser(
	rt: Runtime,
	userId: string,
	input: { username: string; name: string; email?: string | null }
): Promise<boolean> {
	const u = await getUser(rt, userId);
	if (!u || u.password_hash) return false;
	const pk = await rt.db
		.selectFrom('passkeys')
		.select('id')
		.where('user_id', '=', userId)
		.executeTakeFirst();
	if (pk) return false;
	const username = input.username.trim().toLowerCase();
	const bad = validateUsername(username);
	if (bad) throw new DirectoryError(bad);
	const email = input.email?.trim().toLowerCase() || null;
	if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
		throw new DirectoryError('That email doesn’t look right');
	const taken = await rt.db
		.selectFrom('users')
		.select(['username', 'email'])
		.where('id', '!=', userId)
		.where((eb) =>
			eb.or([eb('username', '=', username), ...(email ? [eb('email', '=', email)] : [])])
		)
		.executeTakeFirst();
	if (taken)
		throw new DirectoryError(
			taken.username === username
				? `@${username} is taken`
				: `${email} is already on another account`
		);
	await rt.db
		.updateTable('users')
		.set({ username, name: input.name.trim() || username, email })
		.where('id', '=', userId)
		.execute();
	return true;
}

/**
 * Mark a setup link used. Conditional (still unused, not revoked or expired), so only one
 * of several parallel requests gets it: false means someone else did.
 */
export async function useSetupLink(rt: Runtime, id: string): Promise<boolean> {
	const now = Date.now();
	const res = await rt.db
		.updateTable('setup_links')
		.set({ used_at: now })
		.where('id', '=', id)
		.where('used_at', 'is', null)
		.where('revoked_at', 'is', null)
		.where('expires_at', '>', now)
		.executeTakeFirst();
	return Number(res.numUpdatedRows) > 0;
}

/** Undo `useSetupLink` when what it was used for failed (e.g. the passkey ceremony). */
export async function releaseSetupLink(rt: Runtime, id: string) {
	await rt.db.updateTable('setup_links').set({ used_at: null }).where('id', '=', id).execute();
}
