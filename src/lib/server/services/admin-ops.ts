// Admin operations that touch clients and config: secret rotation and reveal, allowing a
// blocked redirect, writable-mode edits and reloads. Pure server code.
import type { Runtime } from '../runtime.ts';
import { audit, type Actor } from './audit.ts';
import { DirectoryError } from './directory.ts';
import {
	clientGeneration,
	clientSecret,
	externalSecret,
	rebuildProvider
} from '../oidc/provider.ts';
import { sameSite } from '../oidc/redirects.ts';
import {
	addRedirectUriEdit,
	checkWrites,
	commitWrites,
	redirectSnippet,
	setValueEdit,
	type PendingWrite
} from '../config/writer.ts';

const DAY = 86400e3;

/** Files changed through the UI since startup ("changed since startup" badge). */
export function uiChanged(rt: Runtime): Map<string, number> {
	return rt.feature('config.uiChanged', () => new Map<string, number>());
}

export function secretInfo(rt: Runtime, key: string) {
	const cl = rt.config.clients.get(key);
	if (!cl) return null;
	const external = cl.secret
		? 'file' in cl.secret
			? `file ${cl.secret.file}`
			: 'env' in cl.secret
				? `env ${cl.secret.env}`
				: 'a hash'
		: null;
	return { public: cl.public || cl.tokenAuthMethod === 'none', external, prefix: cl.secretPrefix };
}

export async function revealSecret(rt: Runtime, key: string, actor: Actor): Promise<string> {
	const cl = rt.config.clients.get(key);
	if (!cl) throw new DirectoryError(`There’s no app called ${key}`);
	if (cl.type === 'ldap') {
		const { servicePassword } = await import('../ldap/directory.ts');
		await audit(rt, {
			action: 'client.secret_revealed',
			actor,
			client: key,
			details: { client: key, ldap: true }
		});
		return servicePassword(rt, key);
	}
	if (cl.public || cl.tokenAuthMethod === 'none')
		throw new DirectoryError(`${cl.name} is a public client and has no secret`);
	if (cl.secret && 'hash' in cl.secret)
		throw new DirectoryError('This secret is managed externally (only its hash is in config)');
	if (cl.secret && externalSecret(cl) === null)
		throw new DirectoryError('This secret is managed externally and isn’t readable right now');
	const secret = await clientSecret(rt, cl);
	await audit(rt, {
		action: 'client.secret_revealed',
		actor,
		client: key,
		details: { client: key }
	});
	return secret;
}

/** Bump the generation; the previous one keeps working for 24 hours. */
export async function rotateSecret(rt: Runtime, key: string, actor: Actor) {
	const cl = rt.config.clients.get(key);
	if (!cl) throw new DirectoryError(`There’s no app called ${key}`);
	if (cl.public || cl.tokenAuthMethod === 'none')
		throw new DirectoryError(`${cl.name} is a public client and has no secret`);
	if (cl.secret)
		throw new DirectoryError('This secret is managed externally. Change it where it’s stored.');
	const { generation } = await clientGeneration(rt, key);
	const next = generation + 1;
	await rt.db
		.insertInto('client_state')
		.values({
			client_key: key,
			generation: next,
			prev_generation: generation,
			prev_valid_until: Date.now() + DAY
		})
		.onConflict((oc) =>
			oc
				.column('client_key')
				.doUpdateSet({
					generation: next,
					prev_generation: generation,
					prev_valid_until: Date.now() + DAY
				})
		)
		.execute();
	await rebuildProvider(rt);
	await audit(rt, {
		action: 'client.secret_rotated',
		actor,
		client: key,
		details: { client: key, generation: next }
	});
	return next;
}

export function addRedirectCommand(key: string, uri: string) {
	return `idp client add-redirect ${key} ${uri}`;
}

export function redirectFix(rt: Runtime, key: string, uri: string) {
	const cl = rt.config.clients.get(key);
	const same = sameSite(cl?.url, uri);
	return {
		sameSite: same,
		canAllow: same && rt.config.writable,
		command: addRedirectCommand(key, uri),
		snippet: redirectSnippet(key, [...(cl?.redirectUris ?? []), uri]),
		source: rt.config.sources.get(`clients.${key}`) ?? null
	};
}

async function applyWrites(rt: Runtime, writes: PendingWrite[], actorGroups: string[]) {
	checkWrites(rt.config, writes, { actorGroups });
	commitWrites(writes);
	const now = Date.now();
	for (const w of writes) uiChanged(rt).set(w.rel, now);
	const status = await rt.configs.reload(writes.map((w) => w.rel));
	if (!status.ok) throw new DirectoryError('The change was written but didn’t apply. See Config.');
	return writes.map((w) => w.rel);
}

/** Add a blocked redirect to the client's file: same site only, writable config only. */
export async function allowRedirect(
	rt: Runtime,
	key: string,
	uri: string,
	actor: Actor,
	actorGroups: string[]
) {
	const cl = rt.config.clients.get(key);
	if (!cl) throw new DirectoryError(`There’s no app called ${key}`);
	if (!rt.config.writable)
		throw new DirectoryError('Config is read-only. Use the command or snippet instead.');
	if (!sameSite(cl.url, uri))
		throw new DirectoryError('Only addresses on the app’s own site can be added from here');
	const files = await applyWrites(rt, [addRedirectUriEdit(rt.config, key, uri)], actorGroups);
	await rt.db
		.updateTable('redirect_blocks')
		.set({ resolved_at: Date.now() })
		.where('client_key', '=', key)
		.where('uri', '=', uri)
		.where('resolved_at', 'is', null)
		.execute();
	await audit(rt, {
		action: 'client.redirect_allowed',
		actor,
		client: key,
		details: { client: key, uri, file: files[0] }
	});
	return files[0];
}

export async function dismissRedirectBlock(rt: Runtime, id: number) {
	await rt.db
		.updateTable('redirect_blocks')
		.set({ resolved_at: Date.now() })
		.where('id', '=', id)
		.execute();
}

/** Fields the UI can edit in writable mode, and how to parse them. */
export const EDITABLE: Record<
	string,
	{
		section: 'clients' | 'groups';
		path: string;
		kind: 'level' | 'list' | 'bool' | 'duration' | 'string';
	}
> = {
	'clients.level': { section: 'clients', path: 'level', kind: 'level' },
	'clients.allowed_groups': { section: 'clients', path: 'allowed_groups', kind: 'list' },
	'clients.category': { section: 'clients', path: 'category', kind: 'string' },
	'clients.attributes': { section: 'clients', path: 'attributes', kind: 'list' },
	'groups.requestable_by': { section: 'groups', path: 'requestable_by', kind: 'list' },
	'groups.request_expiry': { section: 'groups', path: 'request_expiry', kind: 'duration' },
	'groups.leavable': { section: 'groups', path: 'leavable', kind: 'bool' },
	'groups.description': { section: 'groups', path: 'description', kind: 'string' }
};

export function parseEditable(kind: string, raw: string): unknown {
	const v = raw.trim();
	switch (kind) {
		case 'level':
			if (!['basic', 'mfa', 'strong'].includes(v))
				throw new DirectoryError('Pick basic, mfa or strong');
			return v;
		case 'list':
			return v
				? v
						.split(/[,\s]+/)
						.map((s) => s.trim())
						.filter(Boolean)
				: [];
		case 'bool':
			return v === 'true' || v === 'on' || v === '1';
		default:
			return v === '' ? undefined : v;
	}
}

export async function setConfigValue(
	rt: Runtime,
	section: 'clients' | 'groups',
	key: string,
	field: string,
	raw: string,
	actor: Actor,
	actorGroups: string[]
) {
	const spec = EDITABLE[`${section}.${field}`];
	if (!spec) throw new DirectoryError('That setting can’t be edited here');
	if (!rt.config.writable)
		throw new DirectoryError('Config is read-only. Set config.writable: true to edit from here.');
	const id = `${section}.${key}`;
	if (!rt.config.sources.has(id)) throw new DirectoryError(`${id} isn’t defined in config`);
	const value = parseEditable(spec.kind, raw);
	const files = await applyWrites(
		rt,
		[setValueEdit(rt.config, id, [section, key, spec.path], value)],
		actorGroups
	);
	await audit(rt, {
		action: 'config.edited',
		actor,
		details: { id, path: spec.path, file: files[0], value }
	});
	return files[0];
}

export async function reloadConfig(rt: Runtime, actor: Actor) {
	const status = await rt.configs.reload([]);
	await audit(rt, { action: 'config.reloaded', actor, details: { ok: status.ok } });
	return status;
}

/** 1209600000 → "14d" (the shortest exact unit, as written in config). */
export function durationText(ms: number): string {
	const units: [string, number][] = [
		['d', 86400e3],
		['h', 3600e3],
		['m', 60e3],
		['s', 1e3]
	];
	for (const [u, n] of units) if (ms >= n && ms % n === 0) return `${ms / n}${u}`;
	return `${ms}ms`;
}
