// Seeds the test stack's people. Runs inside the idp container next to the live server:
//   docker compose exec -T idp node --import tsx /stack/seed.mts
// Idempotent: existing users are left alone.
import { startRuntime } from '/app/src/lib/server/runtime.ts';
import { optionsFromEnv } from '/app/src/lib/server/entry.ts';
import { hashPassword } from '/app/src/lib/server/auth/factors.ts';

export const PASSWORD = 'correct horse battery';
const people: [username: string, name: string, groups: string[]][] = [
	['ada', 'Ada Admin', ['admins', 'family', 'grafana-admins']],
	['bob', 'Bob Builder', ['family']],
	['carol', 'Carol Coder', ['family']],
	['dana', 'Dana Reset', ['family']],
	['pat', 'Pat Passkey', ['family']],
	['lee', 'Lee Logout', ['family']],
	['eve', 'Eve Outsider', []]
];

const rt = await startRuntime({ ...optionsFromEnv(), services: false, watch: false });
const now = Date.now();
const pw = await hashPassword(PASSWORD);
for (const [username, name, groups] of people) {
	if (
		await rt.db.selectFrom('users').select('id').where('username', '=', username).executeTakeFirst()
	)
		continue;
	const id = crypto.randomUUID();
	await rt.db
		.insertInto('users')
		.values({
			id,
			username,
			name,
			email: `${username}@test.example`,
			email_verified: 1,
			avatar: null,
			password_hash: pw,
			password_set_at: now,
			created_at: now,
			created_by: null,
			disabled_at: null,
			disabled_by: null,
			last_seen_at: null,
			enrol_required_since: null,
			grace_until: null,
			backup_prompt_dismissed: 1,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: 0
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
				added_at: now
			})
			.execute();
	console.log(`seeded @${username}`);
}
await rt.stop();
