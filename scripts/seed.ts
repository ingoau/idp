// Seed the dev database with the people from the prototypes. `pnpm seed`
import { startRuntime } from '../src/lib/server/runtime.ts';
import { optionsFromEnv } from '../src/lib/server/entry.ts';
import { hashPassword } from '../src/lib/server/auth/factors.ts';
import { randomId } from '../src/lib/server/crypto.ts';

const rt = await startRuntime({ ...optionsFromEnv(), services: false, watch: false });
const now = Date.now();
const day = 86400e3;
const pw = await hashPassword('correct horse battery');
const people: [
	string,
	string,
	string | null,
	string[],
	Partial<{ disabled: boolean; invited: boolean; pw: boolean; ago: number }>
][] = [
	[
		'ingo',
		'Ingo Wolf',
		'ingo@home.example',
		['admins', 'family', 'community-organisers', 'homelab-tinkerers'],
		{ pw: true, ago: 0 }
	],
	['sam', 'Sam Miller', 'sam@example.com', ['family'], { pw: true, ago: 2 * 3600e3 }],
	['priya', 'Priya Rao', 'priya@example.com', ['book-club'], { pw: true, ago: day }],
	[
		'jordan',
		'Jordan Diaz',
		'jordan@example.com',
		['community-organisers'],
		{ pw: true, ago: 3 * day }
	],
	[
		'alex',
		'Alex Lee',
		'alex@example.com',
		['family', 'homelab-tinkerers'],
		{ pw: true, ago: 7 * day }
	],
	['kai', 'Kai Chen', 'kai@example.com', ['community-organisers'], { pw: true, ago: 2 * day }],
	['rosa', 'Rosa Banks', null, ['community-organisers', 'book-club'], { pw: true, ago: 4 * day }],
	['mia', 'Mia Kowalski', 'mia@example.com', [], { invited: true }],
	[
		'tom',
		'Tom Nguyen',
		'tom@example.com',
		['family', 'book-club'],
		{ pw: true, disabled: true, ago: 18 * day }
	]
];
const ids: Record<string, string> = {};
for (const [username, name, email, groups, o] of people) {
	const existing = await rt.db
		.selectFrom('users')
		.select('id')
		.where('username', '=', username)
		.executeTakeFirst();
	const id = existing?.id ?? crypto.randomUUID();
	ids[username] = id;
	if (existing) continue;
	await rt.db
		.insertInto('users')
		.values({
			id,
			username,
			name,
			email,
			email_verified: email ? 1 : 0,
			avatar: null,
			password_hash: o.pw ? pw : null,
			password_set_at: o.pw ? now - 80 * day : null,
			created_at: now - 90 * day,
			created_by: null,
			disabled_at: o.disabled ? now - day : null,
			disabled_by: null,
			last_seen_at: o.ago !== undefined ? now - o.ago : null,
			enrol_required_since: username === 'jordan' ? now - 8 * day : null,
			grace_until: null,
			backup_prompt_dismissed: 0,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: o.invited ? 1 : 0
		})
		.execute();
	for (const g of groups)
		await rt.db
			.insertInto('memberships')
			.values({
				user_id: id,
				group_key: g,
				source: 'manual',
				upstream: null,
				added_by: null,
				added_at: now - 60 * day
			})
			.execute();
}
await rt.db
	.insertInto('attribute_values')
	.values({
		user_id: ids.ingo,
		attr_key: 'household',
		value: '"Wolf"',
		updated_at: now,
		updated_by: null
	})
	.onConflict((oc) => oc.doNothing())
	.execute();
await rt.db
	.insertInto('attribute_values')
	.values({
		user_id: ids.ingo,
		attr_key: 'jellyfin_admin',
		value: 'true',
		updated_at: now,
		updated_by: null
	})
	.onConflict((oc) => oc.doNothing())
	.execute();
const reqs: [string, string, number][] = [
	['priya', 'photography', 2 * 3600e3],
	['sam', 'community-members', 2 * day]
];
for (const [u, g, ago] of reqs)
	await rt.db
		.insertInto('join_requests')
		.values({
			id: randomId(9),
			user_id: ids[u],
			group_key: g,
			created_at: now - ago,
			expires_at: now - ago + 14 * day,
			status: 'pending',
			decided_by: null,
			decided_at: null
		})
		.execute();
const audits: [number, string, string | null, string | null, string | null, object][] = [
	[3 * 60e3, 'signin.success', ids.sam, 'Sam Miller', 'jellyfin', { methods: ['passkey'] }],
	[
		14 * 60e3,
		'group.member_added',
		ids.ingo,
		'Ingo Wolf',
		null,
		{ group: 'family', target: 'Alex Lee' }
	]
];
for (const [ago, action, actor, actorName, client, details] of audits)
	await rt.db
		.insertInto('audit')
		.values({
			at: now - ago,
			ref: null,
			actor_id: actor,
			actor_name: actorName,
			action,
			target_type: 'user',
			target_id: actor,
			target_name: actorName,
			client_key: client,
			ip: '203.0.113.4',
			user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1.15',
			via: 'sign-in',
			details: JSON.stringify(details)
		})
		.execute();
await rt.db
	.insertInto('redirect_blocks')
	.values({
		client_key: 'immich',
		uri: 'http://photos.localhost:5174/auth/callback',
		same_site: 1,
		count: 3,
		first_at: now - 3 * 3600e3,
		last_at: now - 3600e3,
		ref: '7F3A-91C2',
		user_id: ids.sam,
		resolved_at: null
	})
	.execute();
await rt.db
	.insertInto('audit')
	.values({
		at: now - 3600e3,
		ref: '7F3A-91C2',
		actor_id: null,
		actor_name: 'system',
		action: 'oidc.redirect_blocked',
		target_type: 'user',
		target_id: ids.sam,
		target_name: 'Sam Miller',
		client_key: 'immich',
		ip: '203.0.113.4',
		user_agent: null,
		via: 'system',
		details: JSON.stringify({
			uri: 'http://photos.localhost:5174/auth/callback',
			allowed: ['http://photos.localhost:5174/auth/login', 'app.immich:///oauth-callback'],
			same_site: true
		})
	})
	.execute();
console.log(
	'seeded',
	Object.keys(ids).join(', '),
	'· password for everyone: correct horse battery'
);
await rt.stop();
