// authentik via its REST API (/api/v3/core/users/ and /core/groups/), with an API token.
import { cleanUsers, type ImportedUser, type SourceResult } from './common.ts';

interface AkUser {
	pk: number;
	username: string;
	name?: string;
	email?: string;
	is_active?: boolean;
	type?: string; // internal | external | service_account | internal_service_account
	groups?: (string | number)[];
	groups_obj?: { pk: string; name: string }[] | null;
}

interface AkGroup {
	pk: string;
	name: string;
}

interface Page<T> {
	pagination?: { next?: number };
	results: T[];
}

export function mapAuthentikUsers(users: AkUser[], groups: AkGroup[]): SourceResult {
	const names = new Map(groups.map((g) => [String(g.pk), g.name]));
	const skipped: SourceResult['skipped'] = [];
	const rows: ImportedUser[] = [];
	for (const u of users) {
		if (
			u.type === 'service_account' ||
			u.type === 'internal_service_account' ||
			u.username.startsWith('ak-outpost-')
		) {
			skipped.push({ username: u.username, reason: 'service account' });
			continue;
		}
		const gs = u.groups_obj?.length
			? u.groups_obj.map((g) => g.name)
			: (u.groups ?? []).map((pk) => names.get(String(pk))).filter((g): g is string => !!g);
		rows.push({
			username: u.username,
			name: u.name ?? '',
			email: u.email || null,
			groups: gs,
			disabled: u.is_active === false
		});
	}
	return cleanUsers(rows, skipped);
}

async function all<T>(f: typeof fetch, url: string, token: string): Promise<T[]> {
	const out: T[] = [];
	let page = 1;
	for (let i = 0; i < 1000; i++) {
		const sep = url.includes('?') ? '&' : '?';
		const res = await f(`${url}${sep}page=${page}&page_size=100`, {
			headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
			signal: AbortSignal.timeout(30000)
		});
		if (res.status === 401 || res.status === 403)
			throw new Error(`authentik refused the token (${res.status})`);
		if (!res.ok) throw new Error(`authentik request failed: ${url} (${res.status})`);
		const body = (await res.json()) as Page<T>;
		out.push(...body.results);
		const next = body.pagination?.next;
		if (!next) break;
		page = next;
	}
	return out;
}

export async function fetchAuthentik(opts: {
	url: string;
	token: string;
	fetch?: typeof fetch;
}): Promise<SourceResult> {
	const f = opts.fetch ?? fetch;
	const base = opts.url.replace(/\/$/, '').replace(/\/api\/v3$/, '');
	const groups = await all<AkGroup>(
		f,
		`${base}/api/v3/core/groups/?include_users=false`,
		opts.token
	);
	const users = await all<AkUser>(f, `${base}/api/v3/core/users/`, opts.token);
	return mapAuthentikUsers(users, groups);
}
