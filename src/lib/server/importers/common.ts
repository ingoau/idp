// Shared import pipeline: people, emails and memberships from another IdP. No password
// hashes or passkeys come across; every imported person gets a setup link instead.
// Groups that don't exist yet are written to config.d/imported-groups.yaml (or printed
// when config is read-only); memberships of not-yet-declared groups are kept and start
// granting access once the group exists.
import fs from 'node:fs';
import path from 'node:path';
import { parseDocument, YAMLMap } from 'yaml';
import type { Runtime } from '../runtime.ts';
import type { Actor } from '../services/audit.ts';
import { audit } from '../services/audit.ts';
import { createSetupLink, createUser } from '../services/accounts.ts';
import { addMember, validateUsername } from '../services/directory.ts';
import { checkWrites, commitWrites, type PendingWrite } from '../config/writer.ts';

/** Every instance serves its own JSON Schema at /schema/v1.json (static/schema). */
export function schemaLine(baseUrl: string): string {
	return `# yaml-language-server: $schema=${baseUrl.replace(/\/$/, '')}/schema/v1.json`;
}
export const IMPORTED_GROUPS_FILE = 'imported-groups.yaml';

export interface ImportedUser {
	username: string;
	name: string;
	email?: string | null;
	groups: string[];
	/** Disabled in the source system. */
	disabled?: boolean;
}

export interface SourceResult {
	users: ImportedUser[];
	/** Users the source had but we can't take (service accounts, bad data...). */
	skipped: { username: string; reason: string }[];
}

export interface ImportOptions {
	source: string;
	actor: Actor;
	dryRun?: boolean;
	/** Send each person their setup link by email (needs SMTP and an address). */
	email?: boolean;
	includeDisabled?: boolean;
}

export interface ImportedRow {
	id: string;
	username: string;
	name: string;
	email: string | null;
	groups: string[];
	link?: string;
	expiresAt?: number;
	emailed: boolean;
	/** Disabled in the source (--include-disabled): imported disabled, no setup link. */
	disabled?: boolean;
}

export interface ImportReport {
	created: ImportedRow[];
	skipped: { username: string; reason: string }[];
	/** People who already existed (same username and email) and got the groups they lacked. */
	updated: { username: string; groups: string[] }[];
	missingGroups: string[];
	/** Imported people who land in an admin group: worth a second look. */
	admins: string[];
	/** How the missing groups were handled. */
	groupsWritten?: { file: string };
	groupsSnippet?: string;
	groupsError?: string;
}

/** Group names from other systems → idp group keys (`Home Lab` → `home-lab`). */
export function groupKey(name: string): string {
	return name
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64);
}

/** Usernames → idp usernames; null when it can't be made valid. */
export function normaliseUsername(u: string): string | null {
	const v = u.trim().toLowerCase();
	return validateUsername(v) ? null : v;
}

export function normaliseEmail(e: unknown): string | null {
	if (typeof e !== 'string') return null;
	const v = e.trim().toLowerCase();
	return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

/** Turn source rows into clean users; drop anything we can't import with a reason. */
export function cleanUsers(
	rows: ImportedUser[],
	skipped: SourceResult['skipped'] = []
): SourceResult {
	const out: ImportedUser[] = [];
	const seen = new Set<string>();
	for (const r of rows) {
		const username = normaliseUsername(r.username);
		if (!username) {
			skipped.push({
				username: r.username,
				reason: 'username isn’t valid here (2–32 of a-z 0-9 . _ -, starting with a letter)'
			});
			continue;
		}
		if (seen.has(username)) {
			skipped.push({ username: r.username, reason: `appears twice as ${username}` });
			continue;
		}
		seen.add(username);
		out.push({
			username,
			name: r.name?.trim() || username,
			email: normaliseEmail(r.email),
			groups: [...new Set(r.groups.map(groupKey).filter(Boolean))],
			disabled: r.disabled
		});
	}
	return { users: out, skipped };
}

/** Snippet for imported-groups.yaml. */
export function groupsYaml(
	groups: string[],
	source: string,
	baseUrl: string,
	existing?: string | null
): string {
	const doc = parseDocument(
		existing ??
			`${schemaLine(baseUrl)}\n# Groups created by \`idp import\`. Edit freely.\nversion: 1\n`
	);
	if (!doc.has('version')) doc.set('version', 1);
	let map = doc.get('groups', true);
	if (!(map instanceof YAMLMap)) {
		map = new YAMLMap();
		doc.set('groups', map);
	}
	for (const g of groups)
		if (!doc.hasIn(['groups', g]))
			doc.setIn(['groups', g], doc.createNode({ description: `Imported from ${source}` }));
	return doc.toString({ lineWidth: 0 });
}

function configWritable(rt: Runtime): boolean {
	return rt.config.writable && rt.configs.isWritableDir();
}

/** Declare missing groups in one file (writable config) or return a snippet to paste. */
export async function declareGroups(
	rt: Runtime,
	groups: string[],
	source: string
): Promise<Pick<ImportReport, 'groupsWritten' | 'groupsSnippet' | 'groupsError'>> {
	if (!groups.length) return {};
	const abs = path.join(rt.config.dir, IMPORTED_GROUPS_FILE);
	const before = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
	const after = groupsYaml(groups, source, rt.config.url, before);
	if (!configWritable(rt)) return { groupsSnippet: groupsYaml(groups, source, rt.config.url) };
	const write: PendingWrite = { abs, rel: IMPORTED_GROUPS_FILE, before, after };
	try {
		checkWrites(rt.config, [write]);
	} catch (e) {
		const probs =
			(e as { problems?: { file?: string; line?: number; message: string }[] }).problems ?? [];
		return {
			groupsSnippet: groupsYaml(groups, source, rt.config.url),
			groupsError: [
				(e as Error).message,
				...probs.map((p) => `${p.file ?? ''}:${p.line ?? ''}: ${p.message}`)
			].join('\n')
		};
	}
	commitWrites([write]);
	await rt.configs.reload([IMPORTED_GROUPS_FILE]);
	return { groupsWritten: { file: IMPORTED_GROUPS_FILE } };
}

export async function runImport(
	rt: Runtime,
	src: SourceResult,
	opts: ImportOptions
): Promise<ImportReport> {
	const report: ImportReport = {
		created: [],
		skipped: [...src.skipped],
		updated: [],
		missingGroups: [],
		admins: []
	};
	const existing = await rt.db.selectFrom('users').select(['id', 'username', 'email']).execute();
	const byUsername = new Map(existing.map((u) => [u.username, u]));
	const usernames = new Set(existing.map((u) => u.username));
	const emails = new Set(existing.map((u) => u.email).filter(Boolean) as string[]);
	const todo: ImportedUser[] = [];
	const adminKeys = new Set(
		[...rt.config.groups.values()].filter((g) => g.isAdmin).map((g) => g.key)
	);
	// A re-run: the same person (username and email match) gets the groups they lack, except
	// admin groups, which are never handed to an existing account by an import.
	const rerun: { id: string; username: string; groups: string[] }[] = [];
	for (const u of src.users) {
		if (u.disabled && !opts.includeDisabled)
			report.skipped.push({
				username: u.username,
				reason: 'disabled in the source (use --include-disabled)'
			});
		else if (usernames.has(u.username)) {
			const ex = byUsername.get(u.username);
			// The same person: the emails match (two accounts without an email aren't a match).
			const same = !!ex?.email && !!u.email && ex.email.toLowerCase() === u.email.toLowerCase();
			if (!ex || !same) {
				report.skipped.push({ username: u.username, reason: 'username already exists' });
				continue;
			}
			const have = new Set(
				(
					await rt.db
						.selectFrom('memberships')
						.select('group_key')
						.where('user_id', '=', ex.id)
						.execute()
				).map((m) => m.group_key)
			);
			const missing = u.groups.filter((g) => !have.has(g));
			const admin = missing.filter((g) => adminKeys.has(g));
			const add = missing.filter((g) => !adminKeys.has(g) && rt.config.groups.has(g));
			if (add.length) rerun.push({ id: ex.id, username: u.username, groups: add });
			report.skipped.push({
				username: u.username,
				reason: add.length
					? `already exists; ${opts.dryRun ? 'would add' : 'added'} ${add.join(', ')}`
					: 'already exists with these groups'
			});
			if (admin.length)
				report.skipped.push({
					username: u.username,
					reason: `not added to admin group ${admin.join(', ')} (already exists; add by hand)`
				});
		} else if (u.email && emails.has(u.email))
			report.skipped.push({
				username: u.username,
				reason: `${u.email} is already on another account`
			});
		else {
			todo.push(u);
			usernames.add(u.username);
			if (u.email) emails.add(u.email);
		}
	}
	report.updated = rerun.map((r) => ({ username: r.username, groups: r.groups }));
	report.admins = todo.filter((u) => u.groups.some((g) => adminKeys.has(g))).map((u) => u.username);
	report.missingGroups = [...new Set(todo.flatMap((u) => u.groups))]
		.filter((g) => !rt.config.groups.has(g))
		.sort();
	if (opts.dryRun) {
		report.created = todo.map((u) => ({
			id: '',
			username: u.username,
			name: u.name,
			email: u.email ?? null,
			groups: u.groups,
			emailed: false,
			...(u.disabled ? { disabled: true } : {})
		}));
		if (report.missingGroups.length)
			report.groupsSnippet = groupsYaml(report.missingGroups, opts.source, rt.config.url);
		return report;
	}
	Object.assign(report, await declareGroups(rt, report.missingGroups, opts.source));
	for (const r of rerun)
		for (const g of r.groups) await addMember(rt, r.id, g, { source: 'import', actor: opts.actor });

	for (const u of todo) {
		let id: string;
		try {
			id = await createUser(
				rt,
				{ username: u.username, name: u.name, email: u.email },
				{ actor: opts.actor, source: `import:${opts.source}` }
			);
		} catch (e) {
			report.skipped.push({ username: u.username, reason: (e as Error).message });
			continue;
		}
		for (const g of u.groups) {
			if (rt.config.groups.has(g))
				await addMember(rt, id, g, { source: 'import', actor: opts.actor });
			else
				// Not declared (read-only config): keep it; it grants access once the group exists.
				await rt.db
					.insertInto('memberships')
					.values({
						user_id: id,
						group_key: g,
						source: 'import',
						upstream: null,
						added_by: opts.actor.id,
						added_at: Date.now()
					})
					.onConflict((oc) => oc.columns(['user_id', 'group_key']).doNothing())
					.execute();
		}
		if (u.disabled) {
			// Kept as it was in the source: disabled, and not sent a way in.
			await rt.db
				.updateTable('users')
				.set({ disabled_at: Date.now(), disabled_by: opts.actor.id })
				.where('id', '=', id)
				.execute();
			report.created.push({
				id,
				username: u.username,
				name: u.name,
				email: u.email ?? null,
				groups: u.groups,
				emailed: false,
				disabled: true
			});
			continue;
		}
		const link = await createSetupLink(rt, id, {
			purpose: 'import',
			actor: opts.actor,
			email: opts.email
		});
		report.created.push({
			id,
			username: u.username,
			name: u.name,
			email: u.email ?? null,
			groups: u.groups,
			link: link.url,
			expiresAt: link.expiresAt,
			emailed: link.emailed
		});
	}
	await audit(rt, {
		action: 'import.completed',
		actor: opts.actor,
		details: {
			source: opts.source,
			created: report.created.length,
			skipped: report.skipped.length,
			groups: report.missingGroups
		}
	});
	return report;
}

function csvCell(v: unknown): string {
	const s = v === null || v === undefined ? '' : String(v);
	return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportCsv(rows: ImportedRow[]): string {
	const head = ['username', 'name', 'email', 'groups', 'setup_link', 'expires', 'emailed'];
	const lines = rows.map((r) =>
		[
			r.username,
			r.name,
			r.email,
			r.groups.join(' '),
			r.link,
			r.expiresAt ? new Date(r.expiresAt).toISOString() : '',
			r.emailed ? 'yes' : 'no'
		]
			.map(csvCell)
			.join(',')
	);
	return [head.join(','), ...lines].join('\n') + '\n';
}
