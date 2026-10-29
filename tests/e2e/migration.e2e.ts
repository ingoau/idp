// Domain migration with two real hostnames on a second dev instance:
// old = old.localhost, new = new.localhost (different sites, so cookies and passkeys don't carry over).
import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import Database from 'better-sqlite3';
import os from 'node:os';
import path from 'node:path';
import { gotoOk, idpWith, virtualAuthenticator } from './helpers';

const PORT = Number(process.env.IDP_E2E_MIGRATION_PORT ?? 5193);
const OLD = `http://old.localhost:${PORT}`;
const NEW = `http://new.localhost:${PORT}`;

let dir: string;
let server: ChildProcess | undefined;
let env: Record<string, string>;

const idpYaml = (server: string) => `version: 1
server:
${server}
groups:
  admins:
    permissions: [admin]
`;

async function waitFor(fn: () => Promise<boolean>, ms = 60_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await fn().catch(() => false)) return;
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error('timed out');
}

/** GET through localhost with a Host header (Node may not resolve *.localhost itself). */
function get(host: string, p: string): Promise<{ status: number; location?: string }> {
	return new Promise((resolve, reject) => {
		http
			.get(
				{ host: '127.0.0.1', port: PORT, path: p, headers: { host: `${host}:${PORT}` } },
				(res) => {
					res.resume();
					resolve({ status: res.statusCode ?? 0, location: res.headers.location });
				}
			)
			.on('error', reject);
	});
}

function passkeyRps(username: string): string[] {
	const db = new Database(path.join(env.IDP_DATA_DIR, 'idp.db'), { readonly: true });
	try {
		return (
			db
				.prepare(
					'SELECT p.rp_id FROM passkeys p JOIN users u ON u.id = p.user_id WHERE u.username = ?'
				)
				.all(username) as { rp_id: string }[]
		).map((r) => r.rp_id);
	} finally {
		db.close();
	}
}

// A fresh dev instance can reload a page under the test (dependency optimisation); one retry.
test.describe.configure({ mode: 'serial', retries: 1 });

test.beforeAll(async () => {
	test.setTimeout(120_000);
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-e2e-migration-'));
	const config = path.join(dir, 'config.d');
	const data = path.join(dir, 'data');
	fs.mkdirSync(config);
	fs.writeFileSync(path.join(config, 'idp.yaml'), idpYaml(`  url: ${OLD}\n  next_url: ${NEW}`));
	env = { IDP_CONFIG_DIR: config, IDP_DATA_DIR: data };
	idpWith(env, 'validate');
	// A person who can sign in: the bootstrap flow is tested elsewhere, so import one.
	fs.writeFileSync(
		path.join(dir, 'users.yml'),
		'users:\n  robin:\n    displayname: Robin Hill\n    email: robin@example.com\n    password: "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$c29tZWhhc2g"\n    groups: [admins]\n'
	);
	idpWith(env, 'import', 'authelia', path.join(dir, 'users.yml'));
	server = spawn('npx', ['vite', 'dev', '--port', String(PORT)], {
		env: { ...process.env, ...env, IDP_DEV_URL: OLD },
		stdio: [
			'ignore',
			fs.openSync(path.join(dir, 'server.log'), 'a'),
			fs.openSync(path.join(dir, 'server.log'), 'a')
		],
		detached: true
	});
	await waitFor(async () => (await get('old.localhost', '/health')).status === 200);
});

test.afterAll(async () => {
	if (server?.pid) {
		try {
			process.kill(-server.pid, 'SIGTERM');
		} catch {
			/* already gone */
		}
	}
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('prepare: handoff from the old host, passkey on the new one; cutover: grace redirect', async ({
	page,
	context
}) => {
	test.setTimeout(120_000);
	// Start in the prepare phase (a retry may find the cutover config).
	const prepareYaml = idpYaml(`  url: ${OLD}\n  next_url: ${NEW}`);
	const file = path.join(env.IDP_CONFIG_DIR, 'idp.yaml');
	if (fs.readFileSync(file, 'utf8') !== prepareYaml) {
		fs.writeFileSync(file, prepareYaml);
		await waitFor(
			async () => !((await get('old.localhost', '/apps')).location ?? '').startsWith(NEW),
			20_000
		);
	}
	await virtualAuthenticator(context, page);

	// On the old address: a setup link gives Robin a passkey there (and a session).
	const link = /(https?:\/\/\S+\/setup\/\S+)/.exec(idpWith(env, 'admin', 'recover', 'robin'))![1];
	expect(link.startsWith(OLD)).toBe(true);
	await gotoOk(page, link);
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: /Create passkey/ }).click();
	// Generous: a fresh dev instance compiles each route on first use.
	await expect(page.getByText(/Got a spare|Passkey made|Good|Hi,/).first()).toBeVisible({
		timeout: 30_000
	});

	// The portal nudges towards the new address; following it runs the handoff.
	await gotoOk(page, `${OLD}/`);
	await page.getByText('Set up your passkey there').click();
	await page.waitForURL(`${NEW}/migrate/passkey**`, { timeout: 15_000 });
	expect(new URL(page.url()).searchParams.get('e')).toBeNull();
	await page.waitForLoadState('networkidle');
	await page
		.getByRole('button', { name: /passkey/i })
		.first()
		.click();
	await expect(page.getByText(/Continue to old\.localhost/).first()).toBeVisible({
		timeout: 15_000
	});

	// Robin now has passkeys for both addresses.
	expect([...new Set(passkeyRps('robin'))].sort()).toEqual(['new.localhost', 'old.localhost']);

	// Cutover: the new address becomes the main one, the old one is a previous URL.
	fs.writeFileSync(
		path.join(env.IDP_CONFIG_DIR, 'idp.yaml'),
		idpYaml(`  url: ${NEW}\n  previous_urls: [${OLD}]`)
	);
	await waitFor(
		async () => ((await get('old.localhost', '/apps')).location ?? '').startsWith(NEW),
		20_000
	);

	// Grace: everything on the old host goes to the same path on the new one…
	await page.goto(`${OLD}/apps?x=1`);
	await expect(page).toHaveURL(new RegExp(`^${NEW}/`));
	// …except the handoff itself.
	expect((await get('old.localhost', '/migrate/start')).location).toBe(
		`${NEW}/migrate/begin?from=${encodeURIComponent(OLD)}`
	);

	// The new passkey signs Robin in on the new address.
	await page.context().clearCookies();
	await gotoOk(page, `${NEW}/signin`);
	await page.waitForLoadState('networkidle');
	const button = page.getByRole('button', { name: 'Sign in with a passkey' });
	if (await button.isVisible().catch(() => false)) await button.click().catch(() => {});
	await expect(page).toHaveURL(`${NEW}/`, { timeout: 15_000 });
	await expect(page.getByText('@robin').first()).toBeAttached();
});
