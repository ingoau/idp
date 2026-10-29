// Browser copy of the server's brand palette (src/lib/server/branding.ts), for the wizard's
// live colour preview. Same OKLCH formula, so what you pick is what you get.
import { clampChroma, formatHex, wcagContrast, type Oklch } from 'culori';

const INK_LIGHT = '#18181b';
const INK_DARK = '#fafafa';

function fit(l: number, c: number, h: number): string {
	const col: Oklch = { mode: 'oklch', l, c, h };
	return formatHex(clampChroma(col, 'oklch'))!;
}

function withContrast(l: number, c: number, h: number, ink: string, dir: 1 | -1): string {
	let hex = fit(l, c, h);
	for (let i = 0; i < 40 && wcagContrast(hex, ink) < 4.5; i++) {
		l += 0.01 * dir;
		hex = fit(l, c, h);
	}
	return hex;
}

export function palette(hue: number) {
	const h = ((hue % 360) + 360) % 360;
	return {
		light: {
			highlight: withContrast(0.87, 0.15, h, INK_LIGHT, 1),
			accent: withContrast(0.58, 0.13, h, '#fafafa', -1),
			ring: fit(0.8, 0.15, h),
			tint: fit(0.96, 0.04, h)
		},
		dark: {
			highlight: withContrast(0.45, 0.11, h, INK_DARK, -1),
			accent: fit(0.78, 0.13, h),
			ring: fit(0.6, 0.13, h),
			tint: fit(0.28, 0.04, h)
		}
	};
}

/** Apply a hue to the page (both colour schemes) by swapping a <style> element. */
export function previewHue(hue: number) {
	const p = palette(hue);
	const v = (o: typeof p.light) =>
		`--idp-highlight:${o.highlight};--idp-accent:${o.accent};--idp-ring:${o.ring};--idp-tint:${o.tint};`;
	let el = document.getElementById('idp-wizard-hue') as HTMLStyleElement | null;
	if (!el) {
		el = document.createElement('style');
		el.id = 'idp-wizard-hue';
		document.head.appendChild(el);
	}
	el.textContent = `:root{${v(p.light)}}@media (prefers-color-scheme: dark){:root{${v(p.dark)}}}`;
}

export function clearPreview() {
	document.getElementById('idp-wizard-hue')?.remove();
}
