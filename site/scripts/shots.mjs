// Screenshots of the built site: node scripts/shots.mjs [baseUrl] [outDir]
// Run `pnpm build && pnpm preview --port <port>` first. Defaults: http://localhost:4329/idp/, screenshots/.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = (process.argv[2] ?? 'http://localhost:4329/idp/').replace(/\/?$/, '/');
const outDir = process.argv[3] ?? 'screenshots';
fs.mkdirSync(outDir, { recursive: true });

const shots = [
	{ name: 'landing-desktop-light', path: '', w: 1440, h: 900, theme: 'light', full: true },
	{ name: 'landing-desktop-dark', path: '', w: 1440, h: 900, theme: 'dark', full: true },
	{
		name: 'landing-mobile-light',
		path: '',
		w: 390,
		h: 844,
		theme: 'light',
		full: true,
		mobile: true
	},
	{
		name: 'landing-mobile-dark',
		path: '',
		w: 390,
		h: 844,
		theme: 'dark',
		full: true,
		mobile: true
	},
	{
		name: 'docs-install-light',
		path: 'getting-started/install/',
		w: 1440,
		h: 1000,
		theme: 'light'
	},
	{
		name: 'docs-security-levels-dark',
		path: 'concepts/security-levels/',
		w: 1440,
		h: 1000,
		theme: 'dark'
	},
	{
		name: 'docs-forward-auth-light',
		path: 'guides/forward-auth/',
		w: 1440,
		h: 1000,
		theme: 'light'
	},
	{
		name: 'docs-configuration-light',
		path: 'reference/configuration/',
		w: 1440,
		h: 1000,
		theme: 'light'
	},
	{
		name: 'docs-mobile-light',
		path: 'concepts/config-as-code/',
		w: 390,
		h: 844,
		theme: 'light',
		mobile: true
	}
];
const only = process.env.ONLY?.split(',');

const browser = await chromium.launch();
for (const s of shots) {
	if (only && !only.some((o) => s.name.includes(o))) continue;
	const ctx = await browser.newContext({
		viewport: { width: s.w, height: s.h },
		colorScheme: s.theme,
		deviceScaleFactor: s.mobile ? 2 : 1,
		isMobile: !!s.mobile,
		hasTouch: !!s.mobile
	});
	await ctx.addInitScript((t) => localStorage.setItem('starlight-theme', t), s.theme);
	const page = await ctx.newPage();
	await page.goto(base + s.path, { waitUntil: 'networkidle' });
	await page.evaluate(() => document.fonts.ready);
	if (s.full) {
		// Lazy images: scroll through once so they load.
		await page.evaluate(async () => {
			for (let y = 0; y < document.body.scrollHeight; y += 600) {
				window.scrollTo(0, y);
				await new Promise((r) => setTimeout(r, 60));
			}
			window.scrollTo(0, 0);
		});
		await page.waitForLoadState('networkidle');
	}
	await page.waitForTimeout(400);
	const file = path.join(outDir, `${s.name}.png`);
	await page.screenshot({ path: file, fullPage: !!s.full });
	console.log(file);
	await ctx.close();
}
await browser.close();
