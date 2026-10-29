// Brand palette from a single hue, computed in OKLCH so contrast stays even across hues.
// Chroma is reduced until each colour fits sRGB, and lightness is nudged until text on
// the highlight meets WCAG AA (4.5:1).
import { clampChroma, converter, formatHex, wcagContrast, type Oklch } from 'culori';

const toOklch = converter('oklch');

export interface Palette {
	light: { highlight: string; accent: string; ring: string; tint: string };
	dark: { highlight: string; accent: string; ring: string; tint: string };
}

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

export function palette(hue: number): Palette {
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

export function hueFromHex(hex: string): number | undefined {
	const c = toOklch(hex);
	if (!c || c.h === undefined || Number.isNaN(c.h)) return undefined;
	return Math.round(c.h);
}

/** CSS variables for the layout `<style>`; custom CSS can override them. */
export function paletteCss(
	p: Palette,
	extra: { radius?: string; spacing?: string; font?: string } = {}
): string {
	const v = (o: Palette['light']) =>
		`--idp-highlight:${o.highlight};--idp-accent:${o.accent};--idp-ring:${o.ring};--idp-tint:${o.tint};`;
	const ex = [
		extra.radius ? `--idp-radius:${extra.radius};` : '',
		extra.spacing ? `--idp-spacing:${extra.spacing};` : '',
		extra.font ? `--idp-font:${extra.font};` : ''
	].join('');
	return `html:root{${v(p.light)}${ex}}@media (prefers-color-scheme: dark){html:root{${v(p.dark)}}}`;
}
