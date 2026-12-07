import { afterAll, describe, expect, it } from 'vitest';
import net from 'node:net';
import { testRt, addUser } from '../web/test-rt.ts';
import { startLdap, ldapStatus } from './server.ts';
import { decodeResponse, encodeBind, encodePaged, encodeSearch, Op } from './protocol.ts';
import { frameLength } from './ber.ts';
import { createAppPassword, revokeAppPassword } from '../auth/factors.ts';
import { addMember, removeMember } from '../services/directory.ts';

const rt = testRt({
	'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
  family: {}
ldap:
  enabled: true
  base_dn: dc=t,dc=example
  listeners:
    plain: { port: 0, host: 127.0.0.1 }
clients:
  jf:
    type: ldap
    allowed_groups: [family]
`
});

/** A tiny LDAP client: send one request, collect responses until the one with `done` tag. */
class Client {
	sock: net.Socket;
	buf = Buffer.alloc(0);
	waiters: (() => void)[] = [];
	msgs: ReturnType<typeof decodeResponse>[] = [];
	constructor(port: number) {
		this.sock = net.connect(port, '127.0.0.1');
		this.sock.on('data', (d) => {
			this.buf = Buffer.concat([this.buf, typeof d === 'string' ? Buffer.from(d) : d]);
			for (;;) {
				const n = frameLength(this.buf);
				if (n === null || this.buf.length < n) break;
				this.msgs.push(decodeResponse(this.buf.subarray(0, n)));
				this.buf = this.buf.subarray(n);
			}
			this.waiters.splice(0).forEach((w) => w());
		});
	}
	async until(tag: number, id: number) {
		for (;;) {
			const i = this.msgs.findIndex((m) => m.tag === tag && m.id === id);
			if (i >= 0) {
				const out = this.msgs.splice(0, i + 1);
				return out;
			}
			await new Promise<void>((r) => this.waiters.push(r));
		}
	}
	async bind(id: number, name: string, pw: string) {
		this.sock.write(encodeBind(id, name, pw));
		return (await this.until(Op.BindResponse, id)).at(-1)!.code;
	}
	async search(id: number, s: Parameters<typeof encodeSearch>[1], controls?: never) {
		this.sock.write(encodeSearch(id, s, controls));
		const out = await this.until(Op.SearchResultDone, id);
		return {
			entries: out.filter((m) => m.tag === Op.SearchResultEntry),
			done: out.at(-1)!
		};
	}
	close() {
		this.sock.destroy();
	}
}

let port = 0;
afterAll(async () => {
	for (const fn of rt.hooks.stop) await fn();
});

async function setup() {
	if (!port) {
		await startLdap(rt);
		port = ldapStatus(rt)[0].address!.port;
	}
	const id = await addUser(rt, { username: `ldap${Math.random().toString(36).slice(2, 7)}` });
	await addMember(rt, id, 'family', { source: 'admin' });
	const ap = await createAppPassword(rt, id, 'jf', 'jellyfin');
	const user = (await rt.db
		.selectFrom('users')
		.select('username')
		.where('id', '=', id)
		.executeTakeFirst())!;
	return { id, ap, username: user.username };
}

const SUCCESS = 0;
const INSUFFICIENT_ACCESS = 50;

describe('LDAP binds stay checked (S17)', () => {
	it('an open bind loses access once its app password is revoked', async () => {
		const { id, ap, username } = await setup();
		const c = new Client(port);
		expect(await c.bind(1, username, ap.password)).toBe(SUCCESS);
		expect(
			(await c.search(2, { base: 'dc=t,dc=example', filter: '(objectClass=*)' })).done.code
		).toBe(SUCCESS);
		await revokeAppPassword(rt, id, ap.id);
		const r = await c.search(3, { base: 'dc=t,dc=example', filter: '(objectClass=*)' });
		expect(r.done.code).toBe(INSUFFICIENT_ACCESS);
		c.close();
	});

	it('an open bind loses access once the user leaves the client’s groups', async () => {
		const { id, ap, username } = await setup();
		const c = new Client(port);
		expect(await c.bind(1, username, ap.password)).toBe(SUCCESS);
		await removeMember(rt, id, 'family', {});
		const r = await c.search(2, { base: 'dc=t,dc=example', filter: '(objectClass=*)' });
		expect(r.done.code).toBe(INSUFFICIENT_ACCESS);
		c.close();
	});
});

describe('LDAP backoff (S11)', () => {
	it('wrong binds from one address don’t lock the account out from another', async () => {
		const { ap, username } = await setup();
		const u = await rt.db
			.selectFrom('users')
			.select('id')
			.where('username', '=', username)
			.executeTakeFirst();
		const c = new Client(port);
		for (let i = 1; i <= 6; i++) await c.bind(i, username, 'wrong');
		// Failures count against this account *from this address* only…
		const keys = (await rt.db.selectFrom('rate_limits').select('key').execute()).map((r) => r.key);
		expect(keys).toContain(`ldap:a:${u!.id}@127.0.0.1`);
		expect(keys).not.toContain(`ldap:a:${u!.id}`);
		// …so the same account from elsewhere is untouched.
		const { check } = await import('../auth/ratelimit.ts');
		expect((await check(rt, 'ldap', `${u!.id}@192.0.2.1`, '192.0.2.1')).waitMs).toBe(0);
		c.close();
		void ap;
	});
});

describe('LDAP paging with a size limit (C15)', () => {
	it('a size limit below the page size never skips entries', async () => {
		const { ap, username } = await setup();
		for (let i = 0; i < 4; i++) {
			const x = await addUser(rt);
			await addMember(rt, x, 'family', { source: 'admin' });
		}
		const c = new Client(port);
		expect(await c.bind(1, username, ap.password)).toBe(SUCCESS);
		const all = await c.search(2, { base: 'dc=t,dc=example', filter: '(objectClass=*)' });
		const want = all.entries.map((e) => e.dn).sort();
		const seen: string[] = [];
		let cookie = Buffer.alloc(0);
		for (let id = 3; id < 100; id++) {
			const ctl = [
				{ type: '1.2.840.113556.1.4.319', critical: false, value: encodePaged(5, cookie) }
			];
			const r = await c.search(
				id,
				{ base: 'dc=t,dc=example', filter: '(objectClass=*)', sizeLimit: 2 },
				ctl as never
			);
			seen.push(...r.entries.map((e) => e.dn!));
			const pc = r.done.controls.find((x) => x.type === '1.2.840.113556.1.4.319');
			const { decodePaged } = await import('./protocol.ts');
			cookie = Buffer.from(decodePaged(pc!.value)!.cookie);
			if (!cookie.length) break;
		}
		expect(seen.sort()).toEqual(want);
		c.close();
	});
});

describe('LDAPS recovers from a failed start (C19)', () => {
	it('starts once the certificate becomes readable', async () => {
		const fs = await import('node:fs');
		const os = await import('node:os');
		const path = await import('node:path');
		const { execFileSync } = await import('node:child_process');
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idp-ldaps-'));
		const cert = path.join(dir, 'cert.pem');
		const key = path.join(dir, 'key.pem');
		const rt2 = testRt({
			'idp.yaml': `
version: 1
groups:
  admins: { permissions: [admin] }
ldap:
  enabled: true
  base_dn: dc=t,dc=example
  listeners:
    ldaps: { port: 0, host: 127.0.0.1, cert: ${cert}, key: ${key} }
`
		});
		const { ldapsCertTick } = await import('./server.ts');
		try {
			await startLdap(rt2);
			expect(ldapStatus(rt2)).toEqual([]);
			execFileSync(
				'openssl',
				[
					'req',
					'-x509',
					'-newkey',
					'ec',
					'-pkeyopt',
					'ec_paramgen_curve:P-256',
					'-nodes',
					'-keyout',
					key,
					'-out',
					cert,
					'-days',
					'1',
					'-subj',
					'/CN=localhost'
				],
				{ stdio: 'ignore' }
			);
			await ldapsCertTick(rt2);
			expect(ldapStatus(rt2).map((l) => l.name)).toEqual(['ldaps']);
		} finally {
			for (const fn of rt2.hooks.stop) await fn();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
