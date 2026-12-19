// The idp command line: "pnpm idp <command>" in the repo, "idp <command>" in the container.
// Uses the same config and data directories as the server (IDP_CONFIG_DIR, IDP_DATA_DIR;
// /config/config.d and /data by default) and is safe to run while the server is up.
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Command, Option } from 'commander';
import { createPatch } from 'diff';
import {
	appliedConfig,
	c,
	CliError,
	cliActor,
	cliOptions,
	formatProblem,
	loadConfig,
	openData,
	runtime,
	shutdown
} from './context.ts';
import { migrateDir } from './config-migrate.ts';
import { backup, defaultBackupPath, restore } from './backup.ts';
import { formatPlan, plan, type Summary } from '../lib/server/config/plan.ts';
import {
	addRedirectUriEdit,
	checkWrites,
	commitWrites,
	ConfigWriteError,
	redirectSnippet
} from '../lib/server/config/writer.ts';
import { closest } from '../lib/server/util/text.ts';
import { idpVersion } from '../lib/server/version.ts';
import { removalWarning } from '../lib/server/migration/index.ts';
import type { ImportReport, SourceResult } from '../lib/server/importers/common.ts';

const program = new Command();
program
	.name('idp')
	.description(
		'Manage idp from the shell. Config: $IDP_CONFIG_DIR (/config/config.d), data: $IDP_DATA_DIR (/data).'
	)
	.showHelpAfterError()
	.configureHelp({ sortSubcommands: true });

process.stdout.on('error', (e: NodeJS.ErrnoException) => {
	if (e.code === 'EPIPE') process.exit(0);
	throw e;
});
const out = (s = '') => process.stdout.write(s + '\n');
const err = (s = '') => process.stderr.write(s + '\n');

// version ------------------------------------------------------------------------------
program
	.command('version')
	.description('Print the idp version')
	.action(() => {
		out(idpVersion());
	});

// validate -------------------------------------------------------------------------------
program
	.command('validate')
	.description('Check config.d and print problems as file:line: message (hint)')
	.action(() => {
		const opts = cliOptions();
		const { config, problems } = loadConfig(opts);
		for (const p of problems) out(formatProblem(p, opts.configDir));
		const errors = problems.filter((p) => p.severity === 'error').length;
		const warnings = problems.length - errors;
		if (errors) {
			err(
				c.red(`${errors} error${errors === 1 ? '' : 's'}`) +
					(warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : '')
			);
			process.exitCode = 1;
			return;
		}
		out(
			c.green('✓ config is valid') +
				c.dim(
					` · ${config.fileCount} file${config.fileCount === 1 ? '' : 's'}, ${config.clients.size} clients, ${config.groups.size} groups, ${config.forwardAuth.rules.length} forward-auth rules` +
						(config.bookmarks.size
							? `, ${config.bookmarks.size} bookmark${config.bookmarks.size === 1 ? '' : 's'}`
							: '') +
						(warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : '')
				)
		);
	});

// plan -------------------------------------------------------------------------------------
program
	.command('plan')
	.description('Show what applying the files in config.d would change, without applying it')
	.action(async () => {
		const opts = cliOptions();
		const { config, problems } = loadConfig(opts);
		const errors = problems.filter((p) => p.severity === 'error');
		for (const p of problems) err(formatProblem(p, opts.configDir));
		if (errors.length) {
			err(c.red('Config has errors; nothing would be applied.'));
			process.exitCode = 1;
			return;
		}
		const { db, sqlite } = openData(opts);
		try {
			const row = await db
				.selectFrom('kv')
				.select('value')
				.where('key', '=', 'config.summary')
				.executeTakeFirst();
			const prev = row ? (JSON.parse(row.value) as Summary) : undefined;
			const lines = plan(prev, config);
			out(
				formatPlan(lines)
					.split('\n')
					.map((l) =>
						l.startsWith('+')
							? c.green(l)
							: l.startsWith('-')
								? c.red(l)
								: l.startsWith('!')
									? c.yellow(l)
									: l
					)
					.join('\n')
			);
			const warning = await removalWarning(db, await appliedConfig(db, opts), config);
			if (warning) {
				out();
				out(c.yellow(`! ${warning.message}.`));
				out(c.dim('  See Admin → Migration for setup links and reminders.'));
			}
		} finally {
			sqlite.close();
		}
	});

// config migrate ---------------------------------------------------------------------------
const config = program.command('config').description('Config file maintenance');
config
	.command('migrate')
	.description('Rewrite files written for an older config version, keeping comments')
	.option('--dry-run', 'show what would change without writing')
	.action((o: { dryRun?: boolean }) => {
		const opts = cliOptions();
		const res = migrateDir(opts.configDir, { dryRun: o.dryRun });
		if (!res.length) {
			out('Nothing to do: every file is already version 1.');
			return;
		}
		let failed = 0;
		for (const r of res) {
			const rel = path.relative(opts.configDir, r.file);
			if (r.error) {
				failed++;
				err(`${rel}: ${c.red(r.error)}`);
				continue;
			}
			out(`${rel}: version ${r.from} → ${r.to}${o.dryRun ? c.dim(' (dry run)') : ''}`);
			for (const a of r.applied) out(c.dim(`  · ${a}`));
			if (o.dryRun)
				out(
					createPatch(rel, r.before, r.after, '', '', { context: 2 })
						.split('\n')
						.slice(2)
						.join('\n')
				);
		}
		if (failed) process.exitCode = 1;
	});

// client add-redirect ------------------------------------------------------------------------
const client = program.command('client').description('OIDC clients');
client
	.command('add-redirect')
	.description(
		'Allow another redirect URI for a client (edits the defining file when config is writable)'
	)
	.argument('<id>', 'client key, as in config (e.g. immich)')
	.argument('<uri>', 'redirect URI to allow')
	.action((id: string, uri: string) => {
		const opts = cliOptions();
		const { config, problems } = loadConfig(opts);
		if (problems.some((p) => p.severity === 'error'))
			throw new CliError('Config has errors; run `idp validate` first.');
		const cl =
			config.clients.get(id) ?? [...config.clients.values()].find((x) => x.ids.includes(id));
		if (!cl) {
			const guess = closest(id, [...config.clients.keys()]);
			throw new CliError(
				`There's no client called ${id}.${guess ? ` Did you mean ${guess}?` : ''}`
			);
		}
		let parsed: URL;
		try {
			parsed = new URL(uri);
		} catch {
			throw new CliError(`${uri} isn't a URL`);
		}
		if (['javascript:', 'data:', 'vbscript:', 'file:'].includes(parsed.protocol))
			throw new CliError(`${parsed.protocol} URIs aren't allowed`);
		if (parsed.hash) throw new CliError('Redirect URIs can’t have a #fragment');
		if (cl.redirectUris.includes(uri)) {
			out(`${uri} is already allowed for ${cl.key}.`);
			return;
		}
		const w = addRedirectUriEdit(config, cl.key, uri);
		const src = config.sources.get(`clients.${cl.key}`);
		const where = src ? `${src.file}:${src.line}` : w.rel;
		const writable =
			config.writable &&
			fs.existsSync(config.dir) &&
			(() => {
				try {
					fs.accessSync(path.dirname(w.abs), fs.constants.W_OK);
					return true;
				} catch {
					return false;
				}
			})();
		if (!writable) {
			out(
				`Config is read-only${config.writable ? ' (the directory isn’t writable)' : ' (config.writable is off)'}, so make this change yourself in ${where}:`
			);
			out();
			out(
				createPatch(w.rel, w.before ?? '', w.after, '', '', { context: 2 })
					.split('\n')
					.slice(2)
					.join('\n')
			);
			out(c.dim('Or, as YAML:'));
			out(redirectSnippet(cl.key, [...cl.redirectUris, uri]));
			return;
		}
		try {
			checkWrites(config, [w]);
		} catch (e) {
			if (e instanceof ConfigWriteError)
				throw new CliError(
					[e.message, ...e.problems.map((p) => formatProblem(p, opts.configDir))].join('\n')
				);
			throw e;
		}
		commitWrites([w]);
		out(
			`${c.green('✓')} Added ${uri} to ${cl.key} in ${w.rel}. A running idp picks it up in a second.`
		);
	});

// secret show --------------------------------------------------------------------------------
const secret = program.command('secret').description('Client secrets');
secret
	.command('show')
	.description('Print a client’s current secret (audit-logged)')
	.argument('<id>', 'client key')
	.action(async (id: string) => {
		const rt = await runtime();
		const { clientSecret, clientGeneration, externalSecret } =
			await import('../lib/server/oidc/provider.ts');
		const { audit } = await import('../lib/server/services/audit.ts');
		const cl =
			rt.config.clients.get(id) ?? [...rt.config.clients.values()].find((x) => x.ids.includes(id));
		if (!cl) {
			const guess = closest(id, [...rt.config.clients.keys()]);
			throw new CliError(
				`There's no client called ${id}.${guess ? ` Did you mean ${guess}?` : ''}`
			);
		}
		if (cl.type === 'ldap') {
			// LDAP clients have a service account with a derived bind password instead of a client secret.
			const { servicePassword, serviceDn } = await import('../lib/server/ldap/directory.ts');
			await audit(rt, {
				action: 'client.secret_revealed',
				actor: cliActor(),
				client: cl.key,
				target: { type: 'client', id: cl.key, name: cl.name },
				details: { ldap: true }
			});
			out(`bind_dn        ${serviceDn(rt.config, cl.key)}`);
			out(`password       ${servicePassword(rt, cl.key)}`);
			out(c.dim('derived LDAP service account'));
			return;
		}
		if (cl.tokenAuthMethod === 'none')
			throw new CliError(`${cl.key} is a public client; it has no secret.`);
		if (cl.secret && 'hash' in cl.secret)
			throw new CliError(`${cl.key}'s secret is managed externally (only its hash is configured).`);
		if (cl.secret && externalSecret(cl) === null)
			throw new CliError(
				`${cl.key}'s secret file or env var is missing, so the app can't sign in.`
			);
		const value = await clientSecret(rt, cl);
		const { generation } = await clientGeneration(rt, cl.key);
		await audit(rt, {
			action: 'client.secret_revealed',
			actor: cliActor(),
			client: cl.key,
			target: { type: 'client', id: cl.key, name: cl.name },
			details: { generation }
		});
		const external = cl.secret
			? 'file' in cl.secret
				? `file ${cl.secret.file}`
				: `env ${cl.secret.env}`
			: null;
		out(`client_id      ${cl.id}`);
		out(`client_secret  ${value}`);
		out(
			c.dim(external ? `managed externally (${external})` : `derived · generation ${generation}`)
		);
	});

// admin recover ---------------------------------------------------------------------------------
const admin = program.command('admin').description('Admin access');
admin
	.command('recover')
	.description('Print a one-time setup link for someone who lost their passkeys')
	.argument('<username>')
	.option('--ttl <hours>', 'how long the link works', '24')
	.action(async (username: string, o: { ttl: string }) => {
		const rt = await runtime();
		const { createSetupLink } = await import('../lib/server/services/accounts.ts');
		const { userGroups, isAdminGroups } = await import('../lib/server/services/directory.ts');
		const user = await rt.db
			.selectFrom('users')
			.selectAll()
			.where('username', '=', username.toLowerCase().replace(/^@/, ''))
			.executeTakeFirst();
		if (!user) throw new CliError(`There's no one called @${username}.`);
		if (user.disabled_at)
			err(
				c.yellow(
					`@${user.username} is turned off; turn the account back on before the link will work.`
				)
			);
		const ttl = Math.max(1, Math.min(24 * 14, Number(o.ttl) || 24)) * 3600e3;
		const link = await createSetupLink(rt, user.id, {
			purpose: 'recover',
			actor: cliActor(),
			ttlMs: ttl
		});
		if (!isAdminGroups(rt.config, await userGroups(rt, user.id)))
			err(c.dim(`(@${user.username} isn't an admin; the link works all the same.)`));
		out(
			`Setup link for ${user.name} (@${user.username}). Works once, expires ${new Date(link.expiresAt).toLocaleString()}:`
		);
		out();
		out(`  ${link.url}`);
		out();
	});

// import -------------------------------------------------------------------------------------------
const imp = program
	.command('import')
	.description(
		'Import people, emails and group memberships from another identity provider (no passwords or passkeys)'
	);

function importOptions(cmd: Command) {
	return cmd
		.option('--dry-run', 'show what would be imported')
		.option('--csv <file>', 'write username, email, groups and setup link per person to a CSV file')
		.option('--email', 'email each person their setup link (needs SMTP)')
		.option('--include-disabled', 'also import accounts that are disabled in the source');
}

interface ImportFlags {
	dryRun?: boolean;
	csv?: string;
	email?: boolean;
	includeDisabled?: boolean;
}

async function finishImport(source: string, load: () => Promise<SourceResult>, o: ImportFlags) {
	const rt = await runtime();
	const { runImport, reportCsv } = await import('../lib/server/importers/common.ts');
	if (o.email && !rt.config.smtp)
		throw new CliError('--email needs smtp: in config. Use --csv or the printed links instead.');
	const src = await load();
	const report: ImportReport = await runImport(rt, src, {
		source,
		actor: cliActor(),
		dryRun: o.dryRun,
		email: o.email,
		includeDisabled: o.includeDisabled
	});
	printImport(report, o);
	if (o.csv && !o.dryRun) {
		fs.writeFileSync(o.csv, reportCsv(report.created), { mode: 0o600 });
		out(
			c.dim(
				`Wrote ${report.created.length} rows to ${o.csv}. It contains working setup links; delete it when done.`
			)
		);
	}
}

function printImport(r: ImportReport, o: ImportFlags) {
	const verb = o.dryRun ? 'Would import' : 'Imported';
	out(
		`${c.bold(`${verb} ${r.created.length} ${r.created.length === 1 ? 'person' : 'people'}`)}${r.skipped.length ? c.dim(`, skipped ${r.skipped.length}`) : ''}`
	);
	if (r.created.length) {
		const w = Math.max(...r.created.map((u) => u.username.length));
		for (const u of r.created) {
			const groups = u.groups.length ? c.dim(` [${u.groups.join(', ')}]`) : '';
			const tail = u.disabled
				? c.yellow('disabled (as in the source; no setup link)')
				: o.dryRun
					? (u.email ?? c.dim('no email'))
					: u.emailed
						? `emailed to ${u.email}`
						: (u.link ?? '');
			out(`  ${u.username.padEnd(w)}  ${tail}${groups}`);
		}
	}
	if (r.skipped.length) {
		out();
		out('Skipped:');
		for (const s of r.skipped) out(`  ${s.username}: ${c.dim(s.reason)}`);
	}
	if (r.admins.length) {
		out();
		out(
			c.yellow(
				`! ${r.admins.join(', ')} ${o.dryRun ? 'would join' : 'joined'} an admin group, so ${r.admins.length === 1 ? 'they get' : 'they all get'} full admin access in idp.`
			)
		);
	}
	if (r.missingGroups.length) {
		out();
		if (r.groupsWritten)
			out(
				`${c.green('✓')} Declared ${r.missingGroups.length} new group${r.missingGroups.length === 1 ? '' : 's'} in ${r.groupsWritten.file}: ${r.missingGroups.join(', ')}`
			);
		else {
			out(
				o.dryRun
					? `Would declare ${r.missingGroups.length} new group${r.missingGroups.length === 1 ? '' : 's'} in imported-groups.yaml:`
					: `These groups don't exist yet. Memberships are kept and start working once you add them, e.g. as config.d/imported-groups.yaml:`
			);
			if (r.groupsError) err(c.red(r.groupsError));
			out();
			out(r.groupsSnippet ?? '');
		}
	}
}

importOptions(
	imp
		.command('authelia')
		.description('From Authelia’s users file (users_database.yml)')
		.argument('<users.yml>')
).action(async (file: string, o: ImportFlags) => {
	const { readAutheliaUsers } = await import('../lib/server/importers/authelia.ts');
	if (!fs.existsSync(file)) throw new CliError(`No such file: ${file}`);
	await finishImport('authelia', async () => readAutheliaUsers(file), o);
});

importOptions(
	imp
		.command('lldap')
		.description('From LLDAP, via its GraphQL API')
		.requiredOption('--url <url>', 'LLDAP web address, e.g. http://lldap:17170')
		.option('--user <user>', 'an LLDAP admin', 'admin')
		.addOption(new Option('--password <password>', 'that admin’s password').env('LLDAP_PASSWORD'))
).action(async (o: ImportFlags & { url: string; user: string; password?: string }) => {
	if (!o.password) throw new CliError('Give --password (or set LLDAP_PASSWORD).');
	const { fetchLldap } = await import('../lib/server/importers/lldap.ts');
	await finishImport(
		'lldap',
		() => fetchLldap({ url: o.url, user: o.user, password: o.password! }),
		o
	);
});

importOptions(
	imp
		.command('authentik')
		.description('From authentik, via its REST API')
		.requiredOption('--url <url>', 'authentik address, e.g. https://auth.home.example')
		.addOption(
			new Option('--token <token>', 'an API token (Directory → Tokens)').env('AUTHENTIK_TOKEN')
		)
).action(async (o: ImportFlags & { url: string; token?: string }) => {
	if (!o.token) throw new CliError('Give --token (or set AUTHENTIK_TOKEN).');
	const { fetchAuthentik } = await import('../lib/server/importers/authentik.ts');
	await finishImport('authentik', () => fetchAuthentik({ url: o.url, token: o.token! }), o);
});

// backup --------------------------------------------------------------------------------------------
program
	.command('backup')
	.description(
		'Consistent snapshot of the database plus master.key (when it lives in the data dir)'
	)
	.option(
		'--out <path>',
		'a .tar.gz / .tar file, a directory, or - for stdout (default: <data dir>/backups/)'
	)
	.action(async (o: { out?: string }) => {
		const opts = cliOptions();
		const target = o.out ?? defaultBackupPath(opts.dataDir);
		let res;
		try {
			res = await backup(opts.dataDir, target, process.env, idpVersion());
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
				throw new CliError(
					`Can't write the backup to ${target} (${code === 'EROFS' ? 'read-only file system' : 'permission denied'}).\n` +
						`Give a place idp can write with --out, for example --out ${path.join(opts.dataDir, 'backups')}/, ` +
						'or --out - to stream it to stdout (docker exec … idp backup --out - > idp-backup.tar.gz).'
				);
			if ((e as Error).message?.startsWith('No database at'))
				throw new CliError((e as Error).message);
			throw e;
		}
		const log = target === '-' ? err : out;
		log(`${c.green('✓')} Backup written to ${target === '-' ? 'stdout' : target}`);
		for (const f of res.files)
			log(c.dim(`  ${f.name.padEnd(12)} ${(f.size / 1024).toFixed(1)} KiB`));
		log(c.dim(res.keyNote));
		if (!o.out)
			log(
				c.yellow(
					'It is on the same disk as the data: copy it somewhere else (another machine, offsite).'
				)
			);
	});

// restore ---------------------------------------------------------------------------------------------
program
	.command('restore')
	.description('Put a backup (from idp backup) into the data dir; stop idp first')
	.argument('<backup>', 'a .tar.gz / .tar file or a backup directory')
	.option('--force', 'replace the database (and master.key) in a data dir that isn’t empty')
	.action(async (src: string, o: { force?: boolean }) => {
		const opts = cliOptions();
		const { SCHEMA_VERSION } = await import('../lib/server/db/index.ts');
		let res;
		try {
			res = restore(src, opts.dataDir, { force: o.force, maxSchema: SCHEMA_VERSION });
		} catch (e) {
			throw new CliError((e as Error).message);
		}
		out(`${c.green('✓')} Restored ${res.files.join(' + ')} into ${res.dataDir}`);
		out(
			c.dim(
				`  integrity check ok · schema ${res.schema} · ${res.users} ${res.users === 1 ? 'person' : 'people'}`
			)
		);
		out(c.dim(res.keyNote));
		out(c.dim('Start idp; it applies any newer migrations on start.'));
	});

// keys rotate -----------------------------------------------------------------------------------------
program
	.command('keys')
	.description('Token signing keys')
	.command('rotate')
	.description('Start signing with a new key; old keys stay published for two days')
	.action(async () => {
		const rt = await runtime();
		const { rotateSigningKeys, signingKeys } = await import('../lib/server/oidc/provider.ts');
		const { audit } = await import('../lib/server/services/audit.ts');
		await rotateSigningKeys(rt);
		const keys = await signingKeys(rt);
		await audit(rt, {
			action: 'oidc.keys_rotated',
			actor: cliActor(),
			details: { kid: keys[0].jwk.kid }
		});
		out(`${c.green('✓')} New signing key ${keys[0].jwk.kid}`);
		for (const k of keys.slice(1))
			out(
				c.dim(
					`  ${k.jwk.kid} retires ${k.retire_at ? new Date(k.retire_at).toLocaleString() : 'never'}`
				)
			);
		out(c.dim('A running idp starts using it on its next restart or config change.'));
	});

// users list ------------------------------------------------------------------------------------------
program
	.command('users')
	.description('People')
	.command('list')
	.description('List everyone with their groups')
	.option('--json', 'machine-readable output')
	.action(async (o: { json?: boolean }) => {
		const { db, sqlite } = openData();
		try {
			const users = await db
				.selectFrom('users')
				.select([
					'id',
					'username',
					'name',
					'email',
					'disabled_at',
					'invited',
					'last_seen_at',
					'password_hash'
				])
				.orderBy('username')
				.execute();
			const ms = await db.selectFrom('memberships').select(['user_id', 'group_key']).execute();
			const pk = await db.selectFrom('passkeys').select(['user_id']).execute();
			const groups = new Map<string, string[]>();
			for (const m of ms) groups.set(m.user_id, [...(groups.get(m.user_id) ?? []), m.group_key]);
			const keys = new Map<string, number>();
			for (const k of pk) keys.set(k.user_id, (keys.get(k.user_id) ?? 0) + 1);
			const rows = users.map((u) => ({
				id: u.id,
				username: u.username,
				name: u.name,
				email: u.email,
				status: u.disabled_at ? 'disabled' : u.invited ? 'invited' : 'active',
				groups: (groups.get(u.id) ?? []).sort(),
				passkeys: keys.get(u.id) ?? 0,
				password: !!u.password_hash,
				lastSeen: u.last_seen_at ? new Date(u.last_seen_at).toISOString() : null
			}));
			if (o.json) {
				out(JSON.stringify(rows, null, 2));
				return;
			}
			const w = (k: 'username' | 'name' | 'email') =>
				Math.max(k.length, ...rows.map((r) => (r[k] ?? '—').length));
			const [wu, wn, we] = [w('username'), w('name'), w('email')];
			out(
				c.dim(
					`${'USERNAME'.padEnd(wu)}  ${'NAME'.padEnd(wn)}  ${'EMAIL'.padEnd(we)}  STATUS    KEYS  GROUPS`
				)
			);
			for (const r of rows) {
				const status = r.status === 'active' ? r.status.padEnd(8) : c.yellow(r.status.padEnd(8));
				out(
					`${r.username.padEnd(wu)}  ${r.name.padEnd(wn)}  ${(r.email ?? '—').padEnd(we)}  ${status}  ${String(r.passkeys).padStart(4)}  ${r.groups.join(', ')}`
				);
			}
			out(c.dim(`${rows.length} ${rows.length === 1 ? 'person' : 'people'}`));
		} finally {
			sqlite.close();
		}
	});

try {
	await program.parseAsync(process.argv);
} catch (e) {
	if (e instanceof CliError) {
		err(c.red(e.message));
		process.exitCode = e.code;
	} else if ((e as { friendly?: boolean })?.friendly) {
		err(c.red((e as Error).message));
		process.exitCode = 1;
	} else {
		err(c.red(String((e as Error)?.stack ?? e)));
		process.exitCode = 1;
	}
} finally {
	await shutdown().catch(() => {});
}
