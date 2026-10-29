// App icons from selfh.st, fetched by the server and cached in /data/icons so browsers never
// hot-link a CDN (keeps the app list private and the CSP strict).
import fs from 'node:fs';
import path from 'node:path';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const BASE = process.env.IDP_ICON_BASE ?? 'https://cdn.jsdelivr.net/gh/selfhst/icons';
const MISS_TTL = 24 * 3600e3;

async function fetchIcon(name: string, ext: 'svg' | 'png' | 'webp'): Promise<Buffer | null> {
	try {
		const res = await fetch(`${BASE}/${ext}/${name}.${ext}`, { signal: AbortSignal.timeout(5000) });
		if (!res.ok) return null;
		return Buffer.from(await res.arrayBuffer());
	} catch {
		return null;
	}
}

const TYPES = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' } as const;

export const GET: RequestHandler = async ({ locals, params, url }) => {
	const { rt } = locals;
	if (params.name === '_url') {
		const u = url.searchParams.get('u') ?? '';
		// Only URLs from config (icon_url) are fetched.
		const allowed = [...rt.config.clients.values()].map((c) => c.iconUrl).concat(rt.config.forwardAuth.rules.map((r) => r.iconUrl)).filter(Boolean);
		if (!allowed.includes(u)) error(404, 'Not found');
		return proxy(rt, u);
	}
	const name = params.name.toLowerCase().replace(/[^a-z0-9-]/g, '-');
	const dark = url.searchParams.get('variant') === 'dark';
	const dir = path.join(rt.opts.dataDir, 'icons');
	fs.mkdirSync(dir, { recursive: true });
	// In dark mode only swap to the `-light` variant when the regular icon is dark
	// (monochrome logos); colourful ones stay as they are.
	const candidates = dark && (await isDarkIcon(rt, dir, name)) ? [`${name}-light`, name] : [name];
	for (const n of candidates) {
		for (const ext of ['svg', 'png', 'webp'] as const) {
			const file = path.join(dir, `${n}.${ext}`);
			const miss = `${file}.miss`;
			if (fs.existsSync(file)) return serve(fs.readFileSync(file), ext);
			if (fs.existsSync(miss) && Date.now() - fs.statSync(miss).mtimeMs < MISS_TTL) continue;
			if (!rt.config.ops.iconFetch) continue;
			const buf = await fetchIcon(n, ext);
			if (buf) {
				fs.writeFileSync(file, buf);
				return serve(buf, ext);
			}
			fs.writeFileSync(miss, '');
		}
	}
	error(404, 'No icon');
};

function serve(buf: Buffer, ext: keyof typeof TYPES) {
	return new Response(new Uint8Array(buf), {
		headers: {
			'content-type': TYPES[ext],
			'cache-control': 'public, max-age=86400',
			'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'"
		}
	});
}

async function proxy(rt: App.Locals['rt'], u: string) {
	const dir = path.join(rt.opts.dataDir, 'icons', '_url');
	fs.mkdirSync(dir, { recursive: true });
	const key = Buffer.from(u).toString('base64url').slice(0, 120);
	const file = path.join(dir, key);
	if (fs.existsSync(file)) {
		const meta = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
		return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { 'content-type': meta.type, 'cache-control': 'public, max-age=86400', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
	}
	const res = await fetch(u, { signal: AbortSignal.timeout(5000) }).catch(() => null);
	if (!res?.ok) error(404, 'No icon');
	const type = res.headers.get('content-type') ?? 'image/png';
	if (!/^image\//.test(type)) error(404, 'No icon');
	const buf = Buffer.from(await res.arrayBuffer());
	fs.writeFileSync(file, buf);
	fs.writeFileSync(file + '.json', JSON.stringify({ type }));
	return new Response(new Uint8Array(buf), { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
}

/** True when an SVG icon only uses dark colours (so it would vanish on a dark page). */
async function isDarkIcon(rt: App.Locals['rt'], dir: string, name: string): Promise<boolean> {
	const file = path.join(dir, `${name}.svg`);
	let svg: string | null = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
	if (!svg && rt.config.ops.iconFetch) {
		const buf = await fetchIcon(name, 'svg');
		if (buf) {
			fs.writeFileSync(file, buf);
			svg = buf.toString('utf8');
		}
	}
	if (!svg) return false;
	const colors = [...svg.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)].map((m) => m[1]);
	const lum = (hex: string) => {
		const h = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
		const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	if (!colors.length) return !/fill="(white|#fff)/i.test(svg); // default fill is black
	return colors.every((c) => lum(c) < 0.25 || lum(c) > 0.95);
}
