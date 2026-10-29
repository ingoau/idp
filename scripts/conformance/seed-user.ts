// One person for the conformance suite to sign in as. Run with IDP_CONFIG_DIR / IDP_DATA_DIR set.
import { startRuntime } from '../../src/lib/server/runtime.ts';
import { optionsFromEnv } from '../../src/lib/server/entry.ts';
import { hashPassword } from '../../src/lib/server/auth/factors.ts';

const rt = await startRuntime({ ...optionsFromEnv(), services: false, watch: false });
const now = Date.now();
const username = process.env.CONFORMANCE_USER ?? 'conformance';
const password = process.env.CONFORMANCE_PASSWORD ?? 'correct horse battery';
const existing = await rt.db
	.selectFrom('users')
	.select('id')
	.where('username', '=', username)
	.executeTakeFirst();
if (!existing)
	await rt.db
		.insertInto('users')
		.values({
			id: crypto.randomUUID(),
			username,
			name: 'Conformance Tester',
			email: `${username}@example.com`,
			email_verified: 1,
			avatar: null,
			password_hash: await hashPassword(password),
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
console.log(`user ${username} ready`);
await rt.stop();
