import net from 'node:net';
import type { IncomingMessage } from 'node:http';

export function blockList(cidrs: string[]): net.BlockList {
	const bl = new net.BlockList();
	for (const c of cidrs) {
		const [addr, bits] = c.split('/');
		const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
		if (bits) bl.addSubnet(addr, Number(bits), type);
		else bl.addAddress(addr, type);
	}
	return bl;
}

export function normalizeIp(ip: string | undefined | null): string {
	if (!ip) return '';
	return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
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
