// Enrolment: each user must be able to reach the highest level among the apps their groups
// give them. Until they can, sign-ins show a set-up step, skippable during a grace period.
import type { Runtime } from '../runtime.ts';
import type { User } from '../db/schema.ts';
import { levelIndex } from '../config/resolve.ts';
import type { Level } from '../config/schema.ts';
import { capability, levelOptions, type Enrolled } from './levels.ts';
import { requiredLevel, userGroups, type App } from '../services/directory.ts';

export async function enrolled(rt: Runtime, userId: string): Promise<Enrolled> {
	const [keys, totp, user, links] = await Promise.all([
		rt.db.selectFrom('passkeys').select(['uv']).where('user_id', '=', userId).execute(),
		rt.db.selectFrom('totp').select('user_id').where('user_id', '=', userId).executeTakeFirst(),
		rt.db
			.selectFrom('users')
			.select(['password_hash', 'email', 'email_verified'])
			.where('id', '=', userId)
			.executeTakeFirst(),
		rt.db.selectFrom('upstream_links').select('upstream').where('user_id', '=', userId).execute()
	]);
	const c = rt.config;
	return {
		passkeysUv: keys.filter((k) => k.uv).length,
		securityKeys: keys.filter((k) => !k.uv).length,
		password: !!user?.password_hash && !c.auth.passkeysOnly,
		totp: !!totp,
		email: !!(
			user?.email &&
			user.email_verified &&
			c.smtp &&
			c.auth.emailOtp.login &&
			!c.auth.passkeysOnly
		),
		upstreamTrust: links.map((l) => c.upstreams.get(l.upstream)?.trust).filter(Boolean) as Level[]
	};
}

export interface EnrolmentState {
	required: Level;
	because?: App;
	capable: Level | null;
	needed: boolean;
	since: number | null;
	graceEndsAt: number | null;
	daysLeft: number;
	mandatory: boolean;
	/** Admins must already have a passkey. */
	passkeyNeeded: boolean;
}

export async function enrolmentState(
	rt: Runtime,
	user: Pick<User, 'id' | 'enrol_required_since' | 'grace_until'>
): Promise<EnrolmentState> {
	const c = rt.config;
	const groups = await userGroups(rt, user.id);
	const { level, because } = requiredLevel(c, groups);
	const e = await enrolled(rt, user.id);
	const capable = capability(e, levelOptions(c));
	const needed = !capable || levelIndex(capable) < levelIndex(level);
	const since = needed ? (user.enrol_required_since ?? Date.now()) : null;
	const graceEndsAt =
		since === null ? null : Math.max(since + c.auth.gracePeriodMs, user.grace_until ?? 0);
	const daysLeft =
		graceEndsAt === null ? 0 : Math.max(0, Math.ceil((graceEndsAt - Date.now()) / 86400e3));
	return {
		required: level,
		because,
		capable,
		needed,
		since,
		graceEndsAt,
		daysLeft,
		mandatory: needed && graceEndsAt !== null && graceEndsAt <= Date.now(),
		passkeyNeeded: needed && level === 'strong'
	};
}

/** Start or clear the grace clock after groups or factors change. */
export async function updateEnrolmentRequirement(rt: Runtime, userId: string) {
	const user = await rt.db
		.selectFrom('users')
		.select(['id', 'enrol_required_since', 'grace_until'])
		.where('id', '=', userId)
		.executeTakeFirst();
	if (!user) return;
	const s = await enrolmentState(rt, user);
	if (s.needed && !user.enrol_required_since)
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: Date.now() })
			.where('id', '=', userId)
			.execute();
	else if (!s.needed && user.enrol_required_since)
		await rt.db
			.updateTable('users')
			.set({ enrol_required_since: null, grace_until: null })
			.where('id', '=', userId)
			.execute();
}

/** For the "Sam will need to set up a passkey" warning before adding someone to a group. */
export async function wouldRaiseRequirement(
	rt: Runtime,
	userId: string,
	group: string
): Promise<Level | null> {
	const groups = await userGroups(rt, userId);
	const before = requiredLevel(rt.config, groups).level;
	const after = requiredLevel(rt.config, [...groups, group]).level;
	if (levelIndex(after) <= levelIndex(before)) return null;
	const cap = capability(await enrolled(rt, userId), levelOptions(rt.config));
	if (cap && levelIndex(cap) >= levelIndex(after)) return null;
	return after;
}
