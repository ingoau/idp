// Wires the feature modules onto a fresh runtime and prints the startup banner.
import type { Runtime } from './runtime.ts';
import { setupOidc } from './oidc/provider.ts';
import { pruneOidcStore } from './oidc/adapter.ts';
import { startWebhookWorker } from './services/webhooks.ts';
import { startEmailWorker } from './services/email.ts';
import { pruneAudit } from './services/audit.ts';
import { adminUsers } from './services/directory.ts';
import { linkToken, sha256 } from './crypto.ts';
import { startLdap } from './ldap/server.ts';
import { expireJoinRequests } from './services/requests.ts';
import { startUpdateCheck } from './services/updates.ts';
import { pruneRateLimits } from './auth/ratelimit.ts';
import { pruneRetained } from './services/housekeeping.ts';
import { registerUpstreamHooks } from './upstreams/service.ts';

export async function boot(rt: Runtime) {
	await setupOidc(rt);
	registerUpstreamHooks(rt);
	if (!rt.opts.services) return;
	startWebhookWorker(rt);
	startEmailWorker(rt);
	await startLdap(rt);
	const housekeeping = async () => {
		try {
			await pruneOidcStore(rt);
			await pruneAudit(rt);
			await expireJoinRequests(rt);
			await pruneRateLimits(rt);
			await pruneRetained(rt);
			await rt.db
				.deleteFrom('email_codes')
				.where('expires_at', '<', Date.now() - 86400e3)
				.execute();
			await rt.db
				.deleteFrom('sessions')
				.where('expires_at', '<', Date.now() - 30 * 86400e3)
				.execute();
		} catch (e) {
			rt.log.error({ err: e }, 'housekeeping failed');
		}
	};
	void housekeeping();
	const t = setInterval(housekeeping, 3600e3);
	t.unref();
	rt.hooks.stop.push(() => clearInterval(t));
	startUpdateCheck(rt);
	await banner(rt);
}

/** One-time bootstrap link while no admin exists: printed on each start, valid 24h, once. */
export async function ensureBootstrapToken(rt: Runtime): Promise<string | null> {
	if ((await adminUsers(rt)).length) {
		await rt.db.deleteFrom('kv').where('key', '=', 'bootstrap').execute();
		return null;
	}
	const token = linkToken();
	const value = JSON.stringify({ hash: sha256(token), expires: Date.now() + 86400e3 });
	await rt.db
		.insertInto('kv')
		.values({ key: 'bootstrap', value, updated_at: Date.now() })
		.onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: Date.now() }))
		.execute();
	return token;
}

async function banner(rt: Runtime) {
	const c = rt.config;
	const out = (s = '') => process.stdout.write(s + '\n');
	const dim = (s: string) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
	const yellow = (s: string) => (process.stdout.isTTY ? `\x1b[33;1m${s}\x1b[0m` : s);
	const keyNote = {
		generated: `created ${rt.opts.dataDir}/master.key ${dim('(back up /data · or set IDP_MASTER_KEY_FILE)')}`,
		data: `${rt.opts.dataDir}/master.key`,
		env: 'from IDP_MASTER_KEY',
		'file-env': `from ${process.env.IDP_MASTER_KEY_FILE}`
	}[rt.keys.origin];
	out(`idp ${rt.version} starting`);
	out(`${dim('·')} data dir      ${rt.opts.dataDir}`);
	out(`${dim('·')} master key    ${keyNote}`);
	out(
		`${dim('·')} config        ${c.dir} · ${c.fileCount} file${c.fileCount === 1 ? '' : 's'}${c.fileCount ? '' : ', using defaults'}`
	);
	if (rt.configs.latest?.ok === false)
		out(`${dim('·')} ${yellow('config has problems; see the admin Config page')}`);
	const token = await ensureBootstrapToken(rt);
	if (token) {
		out();
		out(`  ${yellow('No admin yet. Open this link to set up idp:')}`);
		out();
		out(`  ${c.url}/setup?token=${token}`);
		out();
		out(`  ${dim('Works once, expires in 24 hours. Restart the container for a new one.')}`);
		// The link only works at server.url: passkeys are tied to that domain, and forms only
		// accept posts from it. An IP address or an SSH tunnel to localhost won't do.
		if (!isLocal(c.url))
			out(
				`  ${dim(`Open it at ${new URL(c.url).host} (through your reverse proxy, over https), not by IP: the passkey you make belongs to that domain.`)}`
			);
		else
			out(
				`  ${dim('server.url is localhost: passkeys made now only work on localhost. Set server.url to the real address first if this is for keeps.')}`
			);
		out();
	}
}

function isLocal(url: string) {
	const h = new URL(url).hostname;
	return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]';
}
