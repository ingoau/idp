// LLDAP via its GraphQL API: log in at /auth/simple/login, then query users and groups.
import { cleanUsers, type ImportedUser, type SourceResult } from './common.ts';

/** LLDAP's own management groups; they don't mean anything in idp. */
const INTERNAL_GROUPS = new Set(['lldap_admin', 'lldap_password_manager', 'lldap_strict_readonly']);

interface LldapUser {
	id: string;
	email?: string | null;
	displayName?: string | null;
	firstName?: string | null;
	lastName?: string | null;
	groups?: { displayName: string }[];
}

export function mapLldapUsers(users: LldapUser[]): SourceResult {
	const rows: ImportedUser[] = users.map((u) => ({
		username: u.id,
		name: u.displayName || [u.firstName, u.lastName].filter(Boolean).join(' '),
		email: u.email ?? null,
		groups: (u.groups ?? []).map((g) => g.displayName).filter((g) => !INTERNAL_GROUPS.has(g))
	}));
	return cleanUsers(rows);
}

export async function fetchLldap(opts: {
	url: string;
	user: string;
	password: string;
	fetch?: typeof fetch;
}): Promise<SourceResult> {
	const f = opts.fetch ?? fetch;
	const base = opts.url.replace(/\/$/, '');
	const login = await f(`${base}/auth/simple/login`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: opts.user, password: opts.password }),
		signal: AbortSignal.timeout(15000)
	});
	if (!login.ok)
		throw new Error(`LLDAP login failed (${login.status}). Check --user and --password.`);
	const { token } = (await login.json()) as { token?: string };
	if (!token) throw new Error('LLDAP login returned no token');
	const query = `query { users { id email displayName firstName lastName groups { displayName } } }`;
	const res = await f(`${base}/api/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify({ query }),
		signal: AbortSignal.timeout(30000)
	});
	if (!res.ok) throw new Error(`LLDAP GraphQL request failed (${res.status})`);
	const body = (await res.json()) as {
		data?: { users: LldapUser[] };
		errors?: { message: string }[];
	};
	if (body.errors?.length)
		throw new Error(`LLDAP: ${body.errors.map((e) => e.message).join('; ')}`);
	return mapLldapUsers(body.data?.users ?? []);
}
