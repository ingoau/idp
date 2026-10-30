// First-run wizard: bootstrap-token checks, the wizard cookie, and the one-time write of
// config.d/idp.yaml. The wizard runs before any admin exists; once the admin has a
// passkey it carries on with their normal session.
import fs from 'node:fs';
import path from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import { sha256, safeEqual, signToken, verifyToken } from '../crypto.ts';
import { adminUsers } from '../services/directory.ts';

export const WIZARD_COOKIE = 'idp_wizard';

export interface WizardClaim {
	/** The raw bootstrap token, so the wizard can move to the public URL and keep going. */
	t: string;
	/** Started without server.url, so it asks the config questions. */
	full: boolean;
	/** We wrote config.d/idp.yaml. */
	wrote?: boolean;
	/** The admin account being set up. */
	uid?: string;
	/** Bootstrap token expiry. */
	until: number;
	/** When the admin account was finished: the wizard's later steps stay open an hour. */
	adminAt?: number;
	exp?: number;
}

export interface Bootstrap {
	hash: string;
	expires: number;
}

export async function bootstrapRecord(rt: Runtime): Promise<Bootstrap | null> {
	const row = await rt.db
		.selectFrom('kv')
		.select('value')
		.where('key', '=', 'bootstrap')
		.executeTakeFirst();
	if (!row) return null;
	try {
		const v = JSON.parse(row.value) as Bootstrap;
		return v.expires > Date.now() ? v : null;
	} catch {
		return null;
	}
}

/** Whether `token` is the live bootstrap token. */
export async function checkBootstrap(
	rt: Runtime,
	token: string | null | undefined
): Promise<Bootstrap | null> {
	if (!token) return null;
	const b = await bootstrapRecord(rt);
	return b && safeEqual(b.hash, sha256(token)) ? b : null;
}

export async function useUpBootstrap(rt: Runtime) {
	await rt.db.deleteFrom('kv').where('key', '=', 'bootstrap').execute();
}

export function wizardClaim(rt: Runtime, event: RequestEvent): WizardClaim | null {
	const t = event.cookies.get(WIZARD_COOKIE);
	return t ? verifyToken<WizardClaim>(rt.keys, 'wizard', t) : null;
}

export function setWizardClaim(rt: Runtime, event: RequestEvent, claim: WizardClaim) {
	const { exp: _exp, ...rest } = claim;
	// Lasts as long as the bootstrap link, and at least a few hours to finish the later steps.
	const ttl = Math.max(claim.until - Date.now(), 6 * 3600e3);
	event.cookies.set(WIZARD_COOKIE, signToken(rt.keys, 'wizard', rest, ttl), {
		path: '/setup',
		httpOnly: true,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:'
	});
}

export function clearWizardClaim(event: RequestEvent) {
	event.cookies.delete(WIZARD_COOKIE, { path: '/setup' });
}

/** How long the wizard's after-account steps stay open once the admin exists. */
export const WIZARD_AFTER_ADMIN_MS = 3600e3;

export type WizardAccess =
	| { kind: 'wizard'; claim: WizardClaim; bootstrap: Bootstrap | null; adminDone: boolean }
	| { kind: 'sorted' } // an admin exists and this browser isn't mid-wizard
	| { kind: 'need-link' } // no admin yet, no valid token
	| { kind: 'expired' }; // a token was given but it's not (or no longer) valid

/** Who may see the wizard: the bootstrap-token holder, then the admin it created. */
export async function wizardAccess(rt: Runtime, event: RequestEvent): Promise<WizardAccess> {
	const claim = wizardClaim(rt, event);
	const s = event.locals.session;
	if (
		claim?.uid &&
		s?.user.id === claim.uid &&
		event.locals.perms.admin &&
		typeof claim.adminAt === 'number' &&
		Date.now() - claim.adminAt < WIZARD_AFTER_ADMIN_MS
	)
		return { kind: 'wizard', claim, bootstrap: await bootstrapRecord(rt), adminDone: true };
	const admins = await adminUsers(rt);
	if (admins.length) return { kind: 'sorted' };
	if (claim) {
		const b = await checkBootstrap(rt, claim.t);
		if (b) return { kind: 'wizard', claim, bootstrap: b, adminDone: false };
	}
	return { kind: event.url.searchParams.has('token') ? 'expired' : 'need-link' };
}

/** server.url as written in config (not the dev fallback). */
export function configuredUrl(rt: Runtime): string | null {
	const u = rt.configs.raw?.merged?.server?.url;
	return u ? u.replace(/\/$/, '') : null;
}

export function canWriteConfig(rt: Runtime): boolean {
	return (
		rt.config.fileCount === 0 && rt.configs.isWritableDir() && !listYaml(rt.configs.dir).length
	);
}

function listYaml(dir: string): string[] {
	try {
		return fs
			.readdirSync(dir, { recursive: true, encoding: 'utf8' })
			.filter((f) => /\.ya?ml$/.test(f));
	} catch {
		return [];
	}
}

export interface WelcomeInput {
	name: string;
	url: string;
	hue: number;
}

export function welcomeYaml(i: WelcomeInput, comment = true): string {
	const q = (s: string) =>
		/^[\w .,'-]+$/.test(s) && !/^\s|\s$/.test(s) && !/^(yes|no|true|false|null|~)$/i.test(s)
			? s
			: JSON.stringify(s);
	return (
		(comment ? '# Written by the setup wizard. Edit freely.\n' : '') +
		`version: 1\nserver:\n  url: ${i.url}\nbranding:\n  name: ${q(i.name)}\n  hue: ${Math.round(i.hue)}\n`
	);
}

export function validateWelcome(raw: { name?: unknown; url?: unknown; hue?: unknown }): {
	input?: WelcomeInput;
	error?: string;
	field?: string;
} {
	const name = String(raw.name ?? '').trim();
	if (!name) return { error: 'Give your setup a name', field: 'name' };
	if (name.length > 60) return { error: 'Keep the name under 60 characters', field: 'name' };
	let url = String(raw.url ?? '')
		.trim()
		.replace(/\/+$/, '');
	if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
	try {
		const u = new URL(url);
		if (u.pathname !== '/' && u.pathname !== '')
			return { error: 'Use just the address, without a path', field: 'url' };
		url = u.origin;
	} catch {
		return { error: 'That address doesn’t look right', field: 'url' };
	}
	const hue = Number(raw.hue);
	if (!Number.isFinite(hue) || hue < 0 || hue > 360)
		return { error: 'Pick a hue from 0 to 360', field: 'hue' };
	return { input: { name, url, hue: Math.round(hue) } };
}

/** The one time idp writes config by itself: an empty, writable config.d. */
export async function writeWelcome(
	rt: Runtime,
	i: WelcomeInput
): Promise<{ ok: boolean; problems: string[] }> {
	const abs = path.join(rt.configs.dir, 'idp.yaml');
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	const tmp = path.join(path.dirname(abs), `.idp.yaml.${process.pid}.tmp`);
	fs.writeFileSync(tmp, welcomeYaml(i));
	fs.renameSync(tmp, abs);
	const st = await rt.configs.reload(['idp.yaml']);
	return {
		ok: st.ok,
		problems: st.problems.filter((p) => p.severity === 'error').map((p) => p.message)
	};
}

export function adminGroupKey(rt: Runtime): string | null {
	return [...rt.config.groups.values()].find((g) => g.isAdmin)?.key ?? null;
}

/** Turn an app name into a client key: `Home Assistant` → `home-assistant`. */
export function clientKeyFor(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64);
}

// Callback paths for a few popular apps; anything else gets a generic guess.
const CALLBACKS: Record<string, (u: string) => string[]> = {
	immich: (u) => [`${u}/auth/login`, `${u}/user-settings`, 'app.immich:///oauth-callback'],
	grafana: (u) => [`${u}/login/generic_oauth`],
	jellyfin: (u) => [`${u}/sso/OID/redirect/idp`],
	nextcloud: (u) => [`${u}/apps/user_oidc/code`],
	gitea: (u) => [`${u}/user/oauth2/idp/callback`],
	forgejo: (u) => [`${u}/user/oauth2/idp/callback`],
	outline: (u) => [`${u}/auth/oidc.callback`],
	portainer: (u) => [`${u}/`],
	audiobookshelf: (u) => [`${u}/auth/openid/callback`, `${u}/auth/openid/mobile-redirect`],
	mealie: (u) => [`${u}/login`],
	paperless: (u) => [`${u}/accounts/oidc/idp/login/callback/`],
	'paperless-ngx': (u) => [`${u}/accounts/oidc/idp/login/callback/`],
	proxmox: (u) => [`${u}`],
	vaultwarden: (u) => [`${u}/identity/connect/oidc-signin`]
};

export function appSnippet(
	rt: Runtime,
	key: string,
	url: string
): { yaml: string; redirectUris: string[]; known: boolean } {
	const u = url.replace(/\/+$/, '');
	const known = !!CALLBACKS[key];
	const redirectUris = known ? CALLBACKS[key](u) : [`${u}/oauth2/callback`];
	const admin = adminGroupKey(rt) ?? 'admins';
	const yaml = `version: 1\nclients:\n  ${key}:\n    url: ${u}\n    redirect_uris: [${redirectUris.join(', ')}]\n    allowed_groups: [${admin}]\n`;
	return { yaml, redirectUris, known };
}
