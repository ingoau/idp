// Test helper: a small Runtime (in-memory SQLite, real keys and config, bus, feature map)
// and a fake RequestEvent, enough for the server-side flow code.
import type { RequestEvent } from '@sveltejs/kit';
import { openDb } from '../db/index.ts';
import { loadKeys } from '../crypto.ts';
import { Bus } from '../bus.ts';
import { load, ADMINS } from '../config/test-helpers.ts';
import type { Runtime } from '../runtime.ts';

const MASTER = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

export function testRt(files: Record<string, string> = { 'groups.yaml': ADMINS }): Runtime {
	const { db } = openDb(':memory:');
	const { config } = load(files);
	const features = new Map<string, unknown>();
	const noop = () => {};
	const log = { info: noop, warn: noop, error: noop, debug: noop, child: () => log };
	return {
		db,
		config,
		keys: loadKeys('/nonexistent', { IDP_MASTER_KEY: MASTER }),
		bus: new Bus(),
		log,
		hooks: { onConfig: [], stop: [] },
		state: features,
		feature<T>(key: string, init: () => T): T {
			if (!features.has(key)) features.set(key, init());
			return features.get(key) as T;
		}
	} as unknown as Runtime;
}

let n = 0;
export async function addUser(
	rt: Runtime,
	over: Partial<{
		username: string;
		email: string | null;
		email_verified: number;
		password_hash: string | null;
		name: string;
	}> = {}
): Promise<string> {
	const id = `u${++n}`;
	await rt.db
		.insertInto('users')
		.values({
			id,
			username: over.username ?? id,
			email: over.email ?? null,
			email_verified: over.email_verified ?? 0,
			name: over.name ?? `User ${id}`,
			avatar: null,
			password_hash: over.password_hash ?? null,
			password_set_at: null,
			created_at: Date.now(),
			created_by: null,
			disabled_at: null,
			disabled_by: null,
			last_seen_at: null,
			enrol_required_since: null,
			grace_until: null,
			backup_prompt_dismissed: 0,
			signed_out_all_at: null,
			signed_out_all_by: null,
			invited: 0
		})
		.execute();
	return id;
}

/** A RequestEvent with a cookie jar, enough for helpers that read/set cookies and locals. */
export function fakeEvent(
	rt: Runtime,
	opts: { cookies?: Record<string, string>; url?: string; locals?: Partial<App.Locals> } = {}
): RequestEvent & { jar: Map<string, string> } {
	const jar = new Map(Object.entries(opts.cookies ?? {}));
	return {
		jar,
		url: new URL(opts.url ?? 'http://localhost:5173/'),
		cookies: {
			get: (k: string) => jar.get(k),
			getAll: () => [...jar].map(([name, value]) => ({ name, value })),
			set: (k: string, v: string) => void jar.set(k, v),
			delete: (k: string) => void jar.delete(k),
			serialize: () => ''
		},
		locals: {
			rt,
			session: null,
			groups: [],
			ip: '203.0.113.9',
			userAgent: 'test',
			perms: { admin: false },
			...opts.locals
		}
	} as unknown as RequestEvent & { jar: Map<string, string> };
}
