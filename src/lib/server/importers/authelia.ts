// Authelia's file backend (users_database.yml):
//   users:
//     john:
//       displayname: John Doe
//       password: $argon2id$...   (never imported)
//       email: john@example.com   (or emails: [..] in some versions)
//       groups: [admins, dev]
//       disabled: false
import fs from 'node:fs';
import { parse } from 'yaml';
import { cleanUsers, type ImportedUser, type SourceResult } from './common.ts';

export function parseAutheliaUsers(text: string): SourceResult {
	const data = parse(text) as { users?: Record<string, Record<string, unknown> | null> } | null;
	if (!data || typeof data !== 'object' || !data.users || typeof data.users !== 'object')
		throw new Error('This doesn’t look like an Authelia users file (no top-level `users:` map)');
	const rows: ImportedUser[] = [];
	for (const [username, u] of Object.entries(data.users)) {
		const v = u ?? {};
		const emails = Array.isArray(v.emails) ? v.emails : [];
		const groups = Array.isArray(v.groups)
			? v.groups.map(String)
			: typeof v.groups === 'string'
				? [v.groups]
				: [];
		const name =
			typeof v.displayname === 'string'
				? v.displayname
				: [v.given_name, v.family_name].filter((x) => typeof x === 'string').join(' ');
		rows.push({
			username,
			name,
			email:
				typeof v.email === 'string' ? v.email : typeof emails[0] === 'string' ? emails[0] : null,
			groups,
			disabled: v.disabled === true
		});
	}
	return cleanUsers(rows);
}

export function readAutheliaUsers(file: string): SourceResult {
	return parseAutheliaUsers(fs.readFileSync(file, 'utf8'));
}
