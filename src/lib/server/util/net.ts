import net from 'node:net';
import type { IncomingMessage } from 'node:http';

export const LOOPBACK = ['127.0.0.0/8', '::1/128'];
export const PRIVATE = [...LOOPBACK, '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];

/** Expands the `loopback` / `private` shorthands of server.trusted_proxies. */
export function expandProxies(list: string[]): string[] {
	const out: string[] = [];
	for (const e of list) {
		const k = e.trim().toLowerCase();
		const add = k === 'loopback' ? LOOPBACK : k === 'private' ? PRIVATE : [e.trim()];
		for (const a of add) if (!out.includes(a)) out.push(a);
	}
	return out;
}

/** Why a trusted_proxies entry can't be used, or null when it's a valid IP, CIDR or shorthand. */
export function proxyEntryProblem(entry: string): string | null {
	const k = entry.trim().toLowerCase();
	if (k === 'loopback' || k === 'private') return null;
	const [addr, bits, extra] = entry.trim().split('/');
	const v = net.isIP(addr);
	if (!v || extra !== undefined)
		return `"${entry}" isn't an IP address, CIDR, \`loopback\` or \`private\``;
	if (bits !== undefined) {
		const n = Number(bits);
		if (!/^\d+$/.test(bits) || n > (v === 6 ? 128 : 32))
			return `"${entry}" has an invalid prefix length`;
	}
	return null;
}

export function blockList(cidrs: string[]): net.BlockList {
	const bl = new net.BlockList();
	for (const c of expandProxies(cidrs)) {
		if (proxyEntryProblem(c)) continue;
		const [addr, bits] = c.split('/');
		const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
		if (bits) bl.addSubnet(addr, Number(bits), type);
		else bl.addAddress(addr, type);
	}
	return bl;
}

export function normalizeIp(ip: string | undefined | null): string {
	if (!ip) return '';
	let v = ip.trim();
	// `[2001:db8::1]:4711` and `1.2.3.4:5678` (Forwarded / some proxies' XFF) carry a port.
	const br = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
	if (br) v = br[1];
	else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.replace(/:\d+$/, '');
	return v.startsWith('::ffff:') ? v.slice(7) : v;
}

export function isTrusted(bl: net.BlockList, ip: string): boolean {
	if (!ip) return false;
	try {
		return bl.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
	} catch {
		return false;
	}
}

export interface ClientAddress {
	ip: string;
	peer: string;
	/** The request came through a trusted proxy. */
	viaProxy: boolean;
	/** Forwarding headers arrived from an address we don't trust. */
	untrustedHeaders: boolean;
}

/** Right-most X-Forwarded-For entry that isn't a trusted proxy, or the configured header. */
export function clientAddress(
	req: IncomingMessage,
	bl: net.BlockList,
	header?: string
): ClientAddress {
	const peer = normalizeIp(req.socket.remoteAddress);
	const trusted = isTrusted(bl, peer);
	const hasFwd = !!(
		req.headers['x-forwarded-for'] ||
		req.headers['forwarded'] ||
		(header && req.headers[header.toLowerCase()])
	);
	if (!trusted) return { ip: peer, peer, viaProxy: false, untrustedHeaders: hasFwd };
	if (header) {
		const v = req.headers[header.toLowerCase()];
		const ip = normalizeIp(Array.isArray(v) ? v[0] : v?.split(',')[0].trim());
		if (ip) return { ip, peer, viaProxy: true, untrustedHeaders: false };
	}
	let chain: string[] = [];
	const xff = req.headers['x-forwarded-for'];
	if (xff)
		chain = (Array.isArray(xff) ? xff.join(',') : xff).split(',').map((s) => normalizeIp(s.trim()));
	else if (req.headers['forwarded']) {
		chain = [...String(req.headers['forwarded']).matchAll(/for="?\[?([^\]";,]+)/gi)].map((m) =>
			normalizeIp(m[1])
		);
	}
	for (let i = chain.length - 1; i >= 0; i--)
		if (!isTrusted(bl, chain[i]))
			return { ip: chain[i], peer, viaProxy: true, untrustedHeaders: false };
	return { ip: chain[0] ?? peer, peer, viaProxy: true, untrustedHeaders: false };
}
