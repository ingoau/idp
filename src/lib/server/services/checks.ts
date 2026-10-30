// The wizard's plumbing checks: proxy, HTTPS, client IPs, hairpin DNS, forward-auth cookie
// domain, clock and email. Each returns ok / warn / off with a short plain-language detail.
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import type { Runtime } from '../runtime.ts';
import type { ClientAddress } from '../util/net.ts';
import { blockList, isTrusted } from '../util/net.ts';
import { trustSuggestion, untrustedForward } from '../http.ts';

export type CheckState = 'ok' | 'warn' | 'off';

export interface Check {
	key: string;
	state: CheckState;
	title: string;
	detail: string;
	/** Longer explanation and fix, shown in the yellow box for warnings. */
	help?: string;
	/** A line to copy (config or compose snippet). */
	code?: string;
}

export interface CheckInput {
	/** Origin the browser used to reach us. */
	origin: string;
	ip: string;
	untrustedForward: boolean;
	/** Browser's clock at the time of the request (ms). */
	browserNow?: number;
}

const PRIVATE = blockList([
	'127.0.0.0/8',
	'::1/128',
	'10.0.0.0/8',
	'172.16.0.0/12',
	'192.168.0.0/16',
	'fc00::/7',
	'169.254.0.0/16',
	'fe80::/10',
	'100.64.0.0/10'
]);
const isPrivate = (ip: string) => isTrusted(PRIVATE, ip);
const isLocalHost = (host: string) =>
	host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		p,
		new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))
	]);
}

function fmtDate(d: Date) {
	return d.toLocaleDateString('en-AU', {
		day: 'numeric',
		month: 'short',
		year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined
	});
}

export async function runChecks(rt: Runtime, input: CheckInput): Promise<Check[]> {
	const t0 = Date.now();
	const c = rt.config;
	const url = new URL(c.url);
	const host = url.hostname;
	const local = isLocalHost(host);

	const [reach, https, hairpin, mail] = await Promise.all([
		checkReach(c.url, input.origin),
		checkHttps(url, local),
		checkHairpin(c.url, host, local),
		checkEmail(rt)
	]);
	return [
		reach,
		https,
		checkClientIp(rt, input),
		hairpin,
		checkForwardAuth(rt, host),
		checkClock(t0, input.browserNow),
		mail
	];
}

function checkReach(publicUrl: string, origin: string): Check {
	const title = 'Reachable through your proxy';
	if (origin === publicUrl)
		return { key: 'reach', state: 'ok', title, detail: `${publicUrl} answered your browser` };
	return {
		key: 'reach',
		state: 'warn',
		title: 'Not opened at the public address',
		detail: `You’re on ${origin}, but idp expects ${publicUrl}`,
		help: `Apps and passkeys use ${publicUrl}. Point your proxy at idp, then open this page there to check it end to end.`
	};
}

async function checkHttps(url: URL, local: boolean): Promise<Check> {
	const title = 'HTTPS';
	if (url.protocol === 'http:') {
		if (local)
			return {
				key: 'https',
				state: 'off',
				title,
				detail: 'Plain http on localhost. Fine for trying things out.'
			};
		return {
			key: 'https',
			state: 'warn',
			title: 'No HTTPS',
			detail: `${url.origin} uses plain http`,
			help: 'Browsers only allow passkeys on https (or localhost), and sign-in cookies need it too. Let your proxy handle certificates, then change server.url to https.'
		};
	}
	try {
		const cert = await withTimeout(
			new Promise<{ validFrom: Date; validTo: Date; authorized: boolean; reason?: string }>(
				(resolve, reject) => {
					const sock = tls.connect(
						{
							host: url.hostname,
							port: Number(url.port || 443),
							servername: url.hostname,
							rejectUnauthorized: false
						},
						() => {
							const pc = sock.getPeerCertificate();
							resolve({
								validFrom: new Date(pc.valid_from),
								validTo: new Date(pc.valid_to),
								authorized: sock.authorized,
								reason: sock.authorizationError ? String(sock.authorizationError) : undefined
							});
							sock.end();
						}
					);
					sock.on('error', reject);
				}
			),
			5000
		);
		const days = Math.floor((cert.validTo.getTime() - Date.now()) / 86400e3);
		if (!cert.authorized)
			return {
				key: 'https',
				state: 'warn',
				title: 'Certificate isn’t trusted',
				detail: cert.reason ?? 'The certificate didn’t check out',
				help: 'Apps will refuse to talk to idp over a certificate they don’t trust. Check your proxy’s certificate setup (Let’s Encrypt or similar).'
			};
		// Short-lived certificates (Let’s Encrypt's 6-day profile, Caddy's internal CA: 12 h) are
		// always "about to expire"; only warn once a third of the lifetime is left.
		const left = cert.validTo.getTime() - Date.now();
		const lifetime = cert.validTo.getTime() - cert.validFrom.getTime();
		if (left < Math.min(14 * 86400e3, lifetime / 3))
			return {
				key: 'https',
				state: 'warn',
				title: 'Certificate expires soon',
				detail: `Valid until ${fmtDate(cert.validTo)} (${Math.max(days, 0)} days)`,
				help: 'Check that your proxy renews certificates automatically.'
			};
		return {
			key: 'https',
			state: 'ok',
			title,
			detail: `Certificate valid until ${fmtDate(cert.validTo)}`
		};
	} catch (e) {
		return {
			key: 'https',
			state: 'warn',
			title: 'Couldn’t check the certificate',
			detail: `${url.host}: ${(e as Error).message}`,
			help: 'idp couldn’t open a secure connection to its own public address. The hairpin check below often explains why.'
		};
	}
}

function checkClientIp(rt: Runtime, input: CheckInput): Check {
	const title = 'Your real IP comes through';
	const last = rt.state.get('http.lastAddress') as { value: ClientAddress } | undefined;
	const addr = last?.value.ip === input.ip ? last.value : undefined;
	const peer = addr?.peer;
	const un = untrustedForward(rt);
	if (input.untrustedForward || un) {
		const s = trustSuggestion(un?.peer ?? peer ?? '');
		return {
			key: 'ip',
			state: 'warn',
			title: 'Your proxy isn’t trusted yet',
			detail: `${un?.header ?? 'Forwarding headers'} came from ${un?.peer ?? peer ?? 'an address'}, which isn’t in trusted_proxies${un ? ` (${un.count} request${un.count === 1 ? '' : 's'})` : ''}`,
			help: `idp trusts no proxy until you say so, and ignores X-Forwarded-For from anyone else, so every request looks like it comes from the proxy. If that address is your reverse proxy, add it to server.trusted_proxies${s.wider ? ` (or ${s.wider.entry}: ${s.wider.why})` : ''}.`,
			code: s.snippet
		};
	}
	if (addr?.viaProxy) {
		const proxy = peer ? ` · proxy ${peer} is trusted` : '';
		return {
			key: 'ip',
			state: 'ok',
			title,
			detail: `We see ${input.ip}${isPrivate(input.ip) ? ' (your local network)' : ''}${proxy}`
		};
	}
	if (isPrivate(input.ip))
		return {
			key: 'ip',
			state: 'off',
			title: 'No proxy in front yet',
			detail: `You’re connecting straight to idp from ${input.ip}. We’ll see real addresses once a proxy forwards them.`
		};
	return {
		key: 'ip',
		state: 'warn',
		title: 'Requests skip the proxy',
		detail: `Requests from ${input.ip} arrive without forwarding headers`,
		help: 'idp should sit behind a reverse proxy that sets X-Forwarded-For and X-Forwarded-Proto. Without one, rate limits and the activity log can’t tell people apart.'
	};
}

async function checkHairpin(publicUrl: string, host: string, local: boolean): Promise<Check> {
	const title = 'Apps can reach idp from this server';
	const disco = `${publicUrl}/.well-known/openid-configuration`;
	let resolved: string[] = [];
	try {
		resolved = (await withTimeout(dns.lookup(host, { all: true }), 3000)).map((a) => a.address);
	} catch {
		/* reported below */
	}
	try {
		const res = await fetch(disco, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
		if (res.ok) {
			const j = (await res.json().catch(() => null)) as { issuer?: string } | null;
			if (j?.issuer)
				return {
					key: 'hairpin',
					state: 'ok',
					title,
					detail: local
						? 'Discovery answers on localhost'
						: `${host} answers from inside the container`
				};
		}
		return {
			key: 'hairpin',
			state: 'warn',
			title: 'Something else answers at that address',
			detail: `${disco} returned ${res.status}`,
			help: `From inside the container, ${host} reaches something that isn’t idp. Check the proxy route for ${host} points at idp.`
		};
	} catch (e) {
		const pub = resolved.find((a) => !isPrivate(a));
		if (!resolved.length)
			return {
				key: 'hairpin',
				state: 'warn',
				title: 'Apps can’t find idp from this server',
				detail: `${host} doesn’t resolve inside the container`,
				help: `Apps that run next to idp look up ${host} to fetch keys and tokens. Add a DNS record for it, or add it to your compose file:`,
				code: `extra_hosts: ["${host}:host-gateway"]`
			};
		return {
			key: 'hairpin',
			state: 'warn',
			title: 'Apps can’t reach idp from this server',
			detail: 'Hairpin DNS',
			help: pub
				? `From inside the container, ${host} resolves to your public IP (${pub}) and the router won’t loop it back. Apps on this server will fail to sign in. Fix it with a local DNS record pointing at your proxy, or add to your compose file:`
				: `From inside the container, ${host} resolves to ${resolved[0]}, but nothing answered there (${(e as Error).message}). Apps on this server will fail to sign in. Point it at your proxy, for example in your compose file:`,
			code: `extra_hosts: ["${host}:host-gateway"]`
		};
	}
}

function checkForwardAuth(rt: Runtime, host: string): Check {
	const title = 'Forward auth cookie';
	const domains = rt.config.forwardAuth.domains;
	if (host === 'localhost' || net.isIP(host))
		return {
			key: 'fa',
			state: 'off',
			title,
			detail: 'Needs a real domain name. Skip it if you only use OIDC apps.'
		};
	if (!domains.length)
		return {
			key: 'fa',
			state: 'off',
			title,
			detail: 'No forward-auth domain set. Only needed for apps behind forward auth.'
		};
	const main =
		domains.find((d) => host === d.domain || host.endsWith(`.${d.domain}`)) ?? domains[0];
	const extra = domains.length > 1 ? ` (and ${domains.length - 1} more)` : '';
	return {
		key: 'fa',
		state: 'ok',
		title,
		detail: `Scoped to .${main.domain}${extra}, so apps under it can share sign-in`
	};
}

function checkClock(serverNow: number, browserNow?: number): Check {
	const title = 'Clock';
	if (!browserNow)
		return { key: 'clock', state: 'off', title, detail: 'Couldn’t compare with your browser' };
	const off = Math.abs(serverNow - browserNow) / 1000;
	if (off < 30)
		return {
			key: 'clock',
			state: 'ok',
			title,
			detail: `In sync (off by ${off < 0.1 ? 'less than 0.1' : off.toFixed(1)} s)`
		};
	return {
		key: 'clock',
		state: 'warn',
		title: 'Clocks disagree',
		detail: `This server and your browser are ${Math.round(off)} s apart`,
		help: 'Tokens and authenticator codes depend on the time. Make sure the host syncs its clock (NTP), or check your own device’s clock.'
	};
}

async function checkEmail(rt: Runtime): Promise<Check> {
	const smtp = rt.config.smtp;
	if (!smtp)
		return {
			key: 'email',
			state: 'off',
			title: 'Email',
			detail: 'Not set up. Optional; add smtp to idp.yaml when you want invites by email.'
		};
	const port = smtp.port ?? 587;
	try {
		await withTimeout(
			new Promise<void>((resolve, reject) => {
				const s = net.connect({ host: smtp.host, port }, () => {
					s.end();
					resolve();
				});
				s.on('error', reject);
			}),
			4000
		);
		return {
			key: 'email',
			state: 'ok',
			title: 'Email',
			detail: `Sending through ${smtp.host}:${port}`
		};
	} catch (e) {
		return {
			key: 'email',
			state: 'warn',
			title: 'Can’t reach your mail server',
			detail: `${smtp.host}:${port}: ${(e as Error).message}`,
			help: 'Invites and reset emails won’t go out. Check the smtp host and port, and that the container can reach it.'
		};
	}
}
