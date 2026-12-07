// Read-only LDAP server (plain and LDAPS listeners, both off unless ldap.enabled).
// Binds: anonymous (root DSE only), LDAP clients' service accounts (derived password),
// and people with an app password for an LDAP client they can use. See directory.ts
// for the tree and visibility rules.
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import type { Runtime } from '../runtime.ts';
import type { Config, ResolvedClient } from '../config/resolve.ts';
import type { User } from '../db/schema.ts';
import { safeEqual } from '../crypto.ts';
import { verifyAppPassword } from '../auth/factors.ts';
import { reserve, failReserved, succeed } from '../auth/ratelimit.ts';
import { inAllowed, userGroups } from '../services/directory.ts';
import { audit } from '../services/audit.ts';
import { BerError, frameLength } from './ber.ts';
import {
	OID,
	Op,
	RESPONSE_FOR,
	Result,
	decodeMessage,
	decodePaged,
	encodeEntry,
	encodeExtendedResponse,
	encodePaged,
	encodeResult,
	formatFilter,
	inScope,
	matches,
	escapeDnValue,
	normalizeDn,
	parseDn,
	selectAttributes,
	type Control,
	type Message,
	type Operation
} from './protocol.ts';
import {
	entriesFor,
	rootDse,
	serviceDn,
	servicePassword,
	userDn,
	type Principal
} from './directory.ts';

const IDLE_MS = 10 * 60e3;
const MAX_CONNECTIONS = 512;
/** Per client address, so one host can't take every slot. */
export const MAX_CONNECTIONS_PER_IP = 32;
/** A connection that hasn't bound by then is closed (root DSE lookups are quick). */
const PRE_BIND_MS = 30_000;
/** Operations queued on one connection before it's cut off. */
export const MAX_QUEUED = 64;
const AUDIT_EVERY_MS = 10 * 60e3;

interface Listener {
	name: 'plain' | 'ldaps';
	server: net.Server;
	certMtime?: number;
}

interface LdapState {
	listeners: Listener[];
	sockets: Set<net.Socket>;
	signature: string;
	hooked: boolean;
	certTimer?: NodeJS.Timeout;
	/** mtime of the LDAPS certificate when starting LDAPS was last tried. */
	ldapsTried?: number;
	lastAudit: Map<string, number>;
	/** Serialises listener restarts (config hooks fire without awaiting). */
	queue: Promise<void>;
}

function state(rt: Runtime): LdapState {
	return rt.feature('ldap', () => ({
		listeners: [],
		sockets: new Set<net.Socket>(),
		signature: '',
		hooked: false,
		lastAudit: new Map(),
		queue: Promise.resolve()
	}));
}

function signature(c: Config): string {
	if (!c.ldap.enabled) return 'off';
	return JSON.stringify({ plain: c.ldap.plain, ldaps: c.ldap.ldaps });
}

export async function startLdap(rt: Runtime) {
	const st = state(rt);
	const run = (fn: () => Promise<void>) =>
		(st.queue = st.queue
			.then(fn)
			.catch((e) => rt.log.error({ err: e }, 'LDAP listener update failed')));
	await run(() => apply(rt, st));
	if (st.hooked) return;
	st.hooked = true;
	rt.hooks.onConfig.push(() =>
		run(async () => {
			if (signature(rt.config) !== st.signature) await apply(rt, st);
		})
	);
	rt.hooks.stop.push(() => run(() => closeAll(st)));
}

async function apply(rt: Runtime, st: LdapState) {
	await closeAll(st);
	const c = rt.config;
	st.signature = signature(c);
	if (!c.ldap.enabled) return;
	if (!c.ldap.plain && !c.ldap.ldaps) {
		rt.log.warn('LDAP is enabled but no listener is configured (ldap.listeners.plain / ldaps)');
		return;
	}
	if (c.ldap.plain) {
		const server = net.createServer((sock) => accept(rt, st, sock));
		await listen(rt, st, { name: 'plain', server }, c.ldap.plain.port, c.ldap.plain.host);
	}
	if (c.ldap.ldaps) {
		st.ldapsTried = mtime(c.ldap.ldaps.cert);
		await startLdaps(rt, st, c.ldap.ldaps);
		// Pick up renewed certificates without a restart, and start LDAPS once the certificate
		// becomes readable when it couldn't start before (e.g. the cert wasn't issued yet).
		st.certTimer = setInterval(() => void ldapsCertTick(rt), LDAPS_CERT_CHECK_MS);
		st.certTimer.unref();
	}
}

/** Reload a renewed LDAPS certificate, or start LDAPS if it couldn't start before. */
export async function ldapsCertTick(rt: Runtime): Promise<void> {
	const st = state(rt);
	const l = rt.config.ldap.enabled ? rt.config.ldap.ldaps : undefined;
	if (!l) return;
	const m = mtime(l.cert);
	if (!m) return;
	const lst = st.listeners.find((x) => x.name === 'ldaps');
	if (!lst) {
		if (m === st.ldapsTried) return;
		st.ldapsTried = m;
		const sig = st.signature;
		await (st.queue = st.queue
			.then(async () => {
				if (st.signature !== sig || st.listeners.some((x) => x.name === 'ldaps')) return;
				await startLdaps(rt, st, l);
			})
			.catch((e) => rt.log.error({ err: e }, 'LDAPS start failed')));
		return;
	}
	if (m === lst.certMtime) return;
	try {
		(lst.server as tls.Server).setSecureContext({
			cert: fs.readFileSync(l.cert),
			key: fs.readFileSync(l.key)
		});
		lst.certMtime = m;
		rt.log.info('LDAPS certificate reloaded');
	} catch (e) {
		rt.log.error({ err: e }, 'LDAPS certificate reload failed');
	}
}

/** How often the LDAPS certificate file is checked (reload, or a late start). */
export const LDAPS_CERT_CHECK_MS = 60_000;

async function startLdaps(
	rt: Runtime,
	st: LdapState,
	l: NonNullable<Config['ldap']['ldaps']>
): Promise<void> {
	let server: tls.Server;
	try {
		server = tls.createServer(
			{ cert: fs.readFileSync(l.cert), key: fs.readFileSync(l.key) },
			(sock) => accept(rt, st, sock)
		);
	} catch (e) {
		rt.log.error({ err: e }, `LDAPS can't start: couldn't read ${l.cert} / ${l.key}`);
		return;
	}
	server.on('tlsClientError', (e) => rt.log.debug({ err: e }, 'LDAPS handshake failed'));
	await listen(rt, st, { name: 'ldaps', server, certMtime: mtime(l.cert) }, l.port, l.host);
}

function mtime(file: string): number | undefined {
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}

function listen(
	rt: Runtime,
	st: LdapState,
	l: Listener,
	port: number,
	host: string
): Promise<void> {
	return new Promise((resolve) => {
		const onError = (e: Error) => {
			rt.log.error({ err: e }, `LDAP (${l.name}) can't listen on ${host}:${port}`);
			resolve();
		};
		l.server.once('error', onError);
		l.server.listen(port, host, () => {
			l.server.off('error', onError);
			l.server.on('error', (e) => rt.log.error({ err: e }, `LDAP (${l.name}) error`));
			st.listeners.push(l);
			rt.log.info(`LDAP${l.name === 'ldaps' ? 'S' : ''} listening on ${host}:${port}`);
			resolve();
		});
	});
}

async function closeAll(st: LdapState) {
	if (st.certTimer) clearInterval(st.certTimer);
	st.certTimer = undefined;
	const ls = st.listeners.splice(0);
	for (const s of st.sockets) s.destroy();
	st.sockets.clear();
	await Promise.all(ls.map((l) => new Promise<void>((r) => l.server.close(() => r()))));
}

/** Address of the listeners, for tests and the admin UI. */
export function ldapStatus(rt: Runtime) {
	const st = state(rt);
	return st.listeners.map((l) => ({
		name: l.name,
		address: l.server.address() as net.AddressInfo | null
	}));
}

// Connections -----------------------------------------------------------------

interface Conn {
	sock: net.Socket;
	ip: string | null;
	buf: Buffer;
	principal: Principal;
	chain: Promise<void>;
	queued: number;
	closed: boolean;
}

function accept(rt: Runtime, st: LdapState, sock: net.Socket) {
	const ip = sock.remoteAddress?.replace(/^::ffff:/, '') ?? null;
	let fromIp = 0;
	for (const s of st.sockets) if (s.remoteAddress?.replace(/^::ffff:/, '') === ip) fromIp++;
	if (st.sockets.size >= MAX_CONNECTIONS || fromIp >= MAX_CONNECTIONS_PER_IP) {
		sock.destroy();
		return;
	}
	st.sockets.add(sock);
	const conn: Conn = {
		sock,
		ip,
		buf: Buffer.alloc(0),
		principal: { kind: 'anonymous' },
		chain: Promise.resolve(),
		queued: 0,
		closed: false
	};
	sock.setTimeout(IDLE_MS, () => sock.destroy());
	const preBind = setTimeout(() => {
		if (conn.principal.kind === 'anonymous') sock.destroy();
	}, PRE_BIND_MS);
	preBind.unref?.();
	sock.on('close', () => {
		conn.closed = true;
		clearTimeout(preBind);
		st.sockets.delete(sock);
	});
	sock.on('error', () => sock.destroy());
	sock.on('data', (data) => {
		// No encoding is set on the socket, so chunks are Buffers (the types also allow strings).
		const chunk = typeof data === 'string' ? Buffer.from(data) : data;
		conn.buf = conn.buf.length ? Buffer.concat([conn.buf, chunk]) : chunk;
		try {
			for (;;) {
				const n = frameLength(conn.buf);
				if (n === null) break;
				const raw = conn.buf.subarray(0, n);
				conn.buf = conn.buf.subarray(n);
				let msg: Message;
				try {
					msg = decodeMessage(raw);
				} catch (e) {
					disconnect(conn, Result.protocolError, e instanceof Error ? e.message : 'bad message');
					return;
				}
				if (conn.queued >= MAX_QUEUED) {
					disconnect(conn, Result.busy, 'Too many outstanding requests');
					return;
				}
				conn.queued++;
				conn.chain = conn.chain
					.then(() => handle(rt, st, conn, msg))
					.finally(() => conn.queued--)
					.catch((e) => {
						rt.log.error({ err: e }, 'LDAP request failed');
						send(
							conn,
							encodeResult(msg.id, responseTag(msg.op), Result.other, 'Something went wrong')
						);
					});
			}
		} catch (e) {
			disconnect(conn, Result.protocolError, e instanceof BerError ? e.message : 'bad message');
		}
	});
}

function responseTag(op: Operation): number {
	switch (op.kind) {
		case 'bind':
			return Op.BindResponse;
		case 'search':
			return Op.SearchResultDone;
		case 'extended':
			return Op.ExtendedResponse;
		case 'other':
			return RESPONSE_FOR[op.tag] ?? Op.ExtendedResponse;
		default:
			return Op.ExtendedResponse;
	}
}

function send(conn: Conn, buf: Buffer) {
	if (!conn.closed && !conn.sock.destroyed) conn.sock.write(buf);
}

function disconnect(conn: Conn, code: number, diag: string) {
	send(conn, encodeExtendedResponse(0, code, diag, { name: OID.noticeOfDisconnection }));
	conn.sock.end();
	conn.closed = true;
}

async function handle(rt: Runtime, st: LdapState, conn: Conn, msg: Message) {
	if (conn.closed) return;
	const op = msg.op;
	switch (op.kind) {
		case 'bind': {
			const r = await bind(rt, st, conn, op);
			conn.principal = r.principal;
			send(conn, encodeResult(msg.id, Op.BindResponse, r.code, r.diag));
			return;
		}
		case 'unbind':
			conn.sock.end();
			conn.closed = true;
			return;
		case 'abandon':
			return;
		case 'search':
			return search(rt, conn, msg, op);
		case 'extended': {
			if (op.oid === OID.whoAmI) {
				const p = await current(rt, conn);
				send(
					conn,
					encodeExtendedResponse(msg.id, Result.success, '', {
						value: p.kind === 'anonymous' ? '' : `dn:${p.dn}`
					})
				);
			} else if (op.oid === OID.startTls)
				send(
					conn,
					encodeExtendedResponse(
						msg.id,
						Result.unavailable,
						'StartTLS isn’t offered here. Use the LDAPS port instead.',
						{ name: OID.startTls }
					)
				);
			else
				send(
					conn,
					encodeExtendedResponse(
						msg.id,
						Result.protocolError,
						`Unsupported extended operation ${op.oid}`
					)
				);
			return;
		}
		case 'other': {
			const tag = RESPONSE_FOR[op.tag];
			if (tag)
				send(
					conn,
					encodeResult(msg.id, tag, Result.unwillingToPerform, 'This directory is read-only')
				);
			else
				send(
					conn,
					encodeExtendedResponse(msg.id, Result.unwillingToPerform, 'Operation not supported')
				);
			return;
		}
	}
}

/** The bound principal, re-checked against the current config and account state. */
async function current(rt: Runtime, conn: Conn): Promise<Principal> {
	const p = conn.principal;
	if (p.kind === 'anonymous') return p;
	const cl = rt.config.clients.get(p.client);
	if (!cl || cl.type !== 'ldap') return (conn.principal = { kind: 'anonymous' });
	if (p.kind === 'user') {
		const u = await rt.db
			.selectFrom('users')
			.select(['disabled_at'])
			.where('id', '=', p.userId)
			.executeTakeFirst();
		if (!u || u.disabled_at) return (conn.principal = { kind: 'anonymous' });
		// The app password it bound with must still exist, and the user must still be allowed
		// to use this client (groups or config may have changed since the bind).
		if (p.appPasswordId) {
			const ap = await rt.db
				.selectFrom('app_passwords')
				.select('id')
				.where('id', '=', p.appPasswordId)
				.where('user_id', '=', p.userId)
				.where('client_key', '=', p.client)
				.executeTakeFirst();
			if (!ap) return (conn.principal = { kind: 'anonymous' });
		}
		const groups = await userGroups(rt, p.userId);
		if (!bindableClients(rt.config, groups).some((x) => x.key === p.client))
			return (conn.principal = { kind: 'anonymous' });
	}
	return p;
}

// Binds -----------------------------------------------------------------------

interface BindResult {
	code: number;
	diag: string;
	principal: Principal;
}

const ANON: Principal = { kind: 'anonymous' };

/** LDAP clients whose app passwords a user may bind with. */
export function bindableClients(c: Config, groups: string[]): ResolvedClient[] {
	return [...c.clients.values()].filter(
		(cl) =>
			cl.type === 'ldap' &&
			cl.appPasswords &&
			(cl.level === 'basic' || cl.appPasswordsAboveBasic) &&
			inAllowed(cl.allowedGroups, groups)
	);
}

/** Resolve a bind name to a service account or a user. */
export async function resolveBindName(
	rt: Runtime,
	name: string
): Promise<{ service?: string; user?: User } | null> {
	const c = rt.config;
	const n = name.trim();
	if (!n.includes('=')) {
		const login = n.toLowerCase();
		const user = await rt.db
			.selectFrom('users')
			.selectAll()
			.where(login.includes('@') ? 'email' : 'username', '=', login)
			.executeTakeFirst();
		return user ? { user } : null;
	}
	let rdns;
	try {
		rdns = parseDn(n);
	} catch {
		return null;
	}
	const [first, ...rest] = rdns;
	const parent = normalizeDn(rest.map((r) => `${r.attr}=${escapeDnValue(r.value)}`).join(','));
	const attr = first.attr.toLowerCase();
	const base = normalizeDn(c.ldap.baseDn);
	if (parent === normalizeDn(`ou=service,${c.ldap.baseDn}`) && (attr === 'uid' || attr === 'cn')) {
		// DNs compare case-insensitively.
		const want = first.value.toLowerCase();
		const cl =
			c.clients.get(first.value) ??
			[...c.clients.values()].find((x) => x.key.toLowerCase() === want);
		return cl?.type === 'ldap' ? { service: cl.key } : null;
	}
	// uid=<username> or entryUUID=<id>, under ou=people (or with no parent at all).
	if (rest.length && parent !== normalizeDn(`ou=people,${c.ldap.baseDn}`) && parent !== base)
		return null;
	let q = rt.db.selectFrom('users').selectAll();
	if (attr === 'uid') q = q.where('username', '=', first.value.toLowerCase());
	else if (attr === 'entryuuid') q = q.where('id', '=', first.value.toLowerCase());
	else if (attr === 'mail') q = q.where('email', '=', first.value.toLowerCase());
	else return null;
	const user = await q.executeTakeFirst();
	return user ? { user } : null;
}

async function bind(
	rt: Runtime,
	st: LdapState,
	conn: Conn,
	op: Extract<Operation, { kind: 'bind' }>
): Promise<BindResult> {
	const c = rt.config;
	if (op.version !== 3)
		return { code: Result.protocolError, diag: 'Only LDAPv3 is supported', principal: ANON };
	if (op.sasl !== undefined)
		return { code: Result.authMethodNotSupported, diag: 'Use a simple bind', principal: ANON };
	const pw = op.simple ?? '';
	if (!op.name && !pw) return { code: Result.success, diag: '', principal: ANON };
	if (!pw)
		return {
			code: Result.unwillingToPerform,
			diag: 'Unauthenticated binds are not allowed',
			principal: ANON
		};

	const target = await resolveBindName(rt, op.name);
	// User binds back off per account *and* address: app passwords are long random strings,
	// so per-address limits stop guessing, and nobody elsewhere can lock the account out.
	const account = target?.service
		? `svc:${target.service}`
		: `${target?.user?.id ?? `dn:${normalizeDn(op.name)}`}@${conn.ip ?? ''}`;
	// Reserved before the (slow) check, so parallel binds can't all slip through.
	const r = await reserve(rt, 'ldap', account, conn.ip);
	if (!r.ok)
		return {
			code: Result.busy,
			diag: `Too many attempts. Try again in ${Math.ceil(r.limit.waitMs / 1000)}s.`,
			principal: ANON
		};

	const failed = async (reason: string): Promise<BindResult> => {
		await failReserved(rt, 'ldap', account, conn.ip);
		const last = st.lastAudit.get(account) ?? 0;
		if (Date.now() - last > AUDIT_EVERY_MS) {
			st.lastAudit.set(account, Date.now());
			await audit(rt, {
				action: 'signin.failed',
				actor: {
					id: target?.user?.id ?? null,
					name: target?.user?.name ?? target?.service ?? op.name.slice(0, 120),
					ip: conn.ip,
					via: 'ldap'
				},
				client: target?.service ?? null,
				details: { method: 'ldap', reason }
			});
		}
		return { code: Result.invalidCredentials, diag: '', principal: ANON };
	};

	if (target?.service) {
		if (!safeEqual(pw, servicePassword(rt, target.service)))
			return failed('service account password');
		await succeed(rt, 'ldap', account, conn.ip);
		return {
			code: Result.success,
			diag: '',
			principal: { kind: 'service', client: target.service, dn: serviceDn(c, target.service) }
		};
	}
	const user = target?.user;
	if (!user || user.disabled_at) return failed(user ? 'disabled' : 'unknown user');
	const groups = await userGroups(rt, user.id);
	let candidates = bindableClients(c, groups);
	// A connection that bound as a client's service account only takes that client's app passwords.
	const prev = conn.principal;
	if (prev.kind === 'service') candidates = candidates.filter((cl) => cl.key === prev.client);
	for (const cl of candidates) {
		const apId = await verifyAppPassword(rt, user.id, cl.key, pw);
		if (apId) {
			await succeed(rt, 'ldap', account, conn.ip);
			return {
				code: Result.success,
				diag: '',
				principal: {
					kind: 'user',
					userId: user.id,
					client: cl.key,
					dn: userDn(c, user),
					appPasswordId: apId
				}
			};
		}
	}
	return failed('app password');
}

// Search ----------------------------------------------------------------------

async function search(
	rt: Runtime,
	conn: Conn,
	msg: Message,
	op: Extract<Operation, { kind: 'search' }>
) {
	const c = rt.config;
	const paged = msg.controls.find((x) => x.type === OID.pagedResults);
	// A paged search always gets the control back, even on errors (an empty cookie ends it).
	const endPaging: Control[] | undefined = paged
		? [{ type: OID.pagedResults, critical: false, value: encodePaged(0, Buffer.alloc(0)) }]
		: undefined;
	const done = (
		code: number,
		diag = '',
		controls: Control[] | undefined = endPaging,
		matched?: string
	) => send(conn, encodeResult(msg.id, Op.SearchResultDone, code, diag, { controls, matched }));
	const unknownCritical = msg.controls.find((x) => x.critical && x.type !== OID.pagedResults);
	if (unknownCritical)
		return done(
			Result.unavailableCriticalExtension,
			`Control ${unknownCritical.type} isn’t supported`
		);

	const base = normalizeDn(op.base);
	// Root DSE.
	if (!base && op.scope === 'base') {
		const e = rootDse(c);
		// Root DSE attributes are operational: "+" asks for them as much as "*" or nothing does.
		const want = op.attributes.map((a) => (a === '+' ? '*' : a));
		if (matches(op.filter, e))
			send(conn, encodeEntry(msg.id, '', selectAttributes(e.attrs, want), op.typesOnly));
		return done(Result.success);
	}
	const p = await current(rt, conn);
	if (p.kind === 'anonymous') return done(Result.insufficientAccessRights, 'Bind first');
	const suffix = normalizeDn(c.ldap.baseDn);
	if (base && base !== suffix && !base.endsWith(',' + suffix))
		return done(Result.noSuchObject, `Not under ${c.ldap.baseDn}`);

	const entries = await entriesFor(rt, p);
	const normalized = entries.map((e) => ({ e, dn: normalizeDn(e.dn) }));
	if (base && !normalized.some((x) => x.dn === base))
		return done(Result.noSuchObject, '', endPaging, c.ldap.baseDn);
	const hits = normalized
		.filter((x) => inScope(x.dn, base, op.scope) && matches(op.filter, x.e))
		.map((x) => x.e);
	rt.log.debug(
		{ base: op.base, scope: op.scope, filter: formatFilter(op.filter), hits: hits.length },
		'LDAP search'
	);

	let start = 0;
	let end = hits.length;
	let pageControl: Control[] | undefined;
	if (paged) {
		let req: ReturnType<typeof decodePaged>;
		try {
			req = decodePaged(paged.value);
		} catch {
			return done(Result.protocolError, 'Bad paged results control');
		}
		const tag = pageTag(op);
		if (req?.cookie.length) {
			// The cookie is "<offset>.<tag of this search>"; anything else is refused.
			const m = /^(\d{1,9})\.([0-9a-f]{16})$/.exec(req.cookie.toString('utf8'));
			const off = m ? Number(m[1]) : NaN;
			if (!m || m[2] !== tag || off > hits.length)
				return done(Result.unwillingToPerform, 'Bad paged results cookie');
			start = off;
		}
		const size = req?.size || hits.length;
		if (req && req.size === 0) {
			// Size 0 abandons the paged search.
			return done(Result.success, '', [
				{ type: OID.pagedResults, critical: false, value: encodePaged(0, Buffer.alloc(0)) }
			]);
		}
		end = Math.min(hits.length, start + size);
		// A size limit below the page size shortens the page; the cookie resumes after it.
		if (op.sizeLimit > 0) end = Math.min(end, start + op.sizeLimit);
		const cookie = end < hits.length ? Buffer.from(`${end}.${tag}`) : Buffer.alloc(0);
		pageControl = [
			{ type: OID.pagedResults, critical: false, value: encodePaged(hits.length, cookie) }
		];
	}
	let sent = 0;
	for (const e of hits.slice(start, end)) {
		if (op.sizeLimit > 0 && sent >= op.sizeLimit)
			return done(Result.sizeLimitExceeded, '', pageControl);
		send(conn, encodeEntry(msg.id, e.dn, selectAttributes(e.attrs, op.attributes), op.typesOnly));
		sent++;
	}
	done(Result.success, '', pageControl);
}

/** Ties a paging cookie to the search it came from. */
function pageTag(op: Extract<Operation, { kind: 'search' }>): string {
	return crypto
		.createHash('sha256')
		.update(`${normalizeDn(op.base)}|${op.scope}|${formatFilter(op.filter)}`)
		.digest('hex')
		.slice(0, 16);
}
