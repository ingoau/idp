// Screenshot helper: node scripts/shot.mjs <url> <out.png> [width] [height] [dark] [loginAs]
import { chromium } from '@playwright/test';
const [url, out, w = '1280', h = '900', scheme = 'light', login] = process.argv.slice(2);
const browser = await chromium.launch();
const ctx = await browser.newContext({
	viewport: { width: +w, height: +h },
	colorScheme: scheme,
	deviceScaleFactor: 1
});
const page = await ctx.newPage();
if (login) {
	const [u, p] = login.split(':');
	await page.goto(new URL('/signin', url).href);
	await page.fill('#login', u);
	await page.click('text=Continue');
	await page.fill('#password', p);
	await page.click('button:has-text("Sign in")');
	await page.waitForLoadState('networkidle');
}
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await page.screenshot({ path: out, fullPage: true });
console.log(page.url());
await browser.close();
