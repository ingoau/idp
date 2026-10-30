// Hand-drawn marks (highlight, underline, box, circle, strike, bracket) as plain SVG, drawn with roughjs
// from a fixed seed. The same input always gives the same strokes, so marks are rendered on the server,
// hydrate without changing and look the same after a reload. Shared by the app (Mark.svelte) and the
// docs site (site/src/components/Mark.astro, the sidebar highlight).
//
// The drawing is made for a nominal box (w×h) and stretched over the real element by the SVG
// (preserveAspectRatio="none"), so no measuring is needed. Strokes don't scale (vector-effect), only
// the highlighter's, which is meant to be as tall as the text.
import rough from 'roughjs';

export type MarkKind = 'highlight' | 'underline' | 'box' | 'circle' | 'strike' | 'bracket';
export type Bracket = 'left' | 'right' | 'top' | 'bottom';

export interface MarkOptions {
	/** Nominal size of the marked element; the drawing is stretched to the real size. */
	w?: number;
	h?: number;
	/** Anything stable: the same seed gives the same strokes. */
	seed?: string;
	padding?: number | [number, number];
	strokeWidth?: number;
	iterations?: number;
	brackets?: Bracket[];
}

export interface MarkDrawing {
	viewBox: string;
	/** How far the SVG reaches past the element, in px: top, right, bottom, left. */
	inset: [number, number, number, number];
	paths: string[];
	strokeWidth: number;
	/** Highlighter strokes scale with the drawing; outlines keep their width. */
	scaleStroke: boolean;
}

/** Room for the wobble so mask images and clipped containers don't cut strokes off. */
const BLEED = 4;

const DEFAULTS: Record<
	MarkKind,
	{ padding: number | [number, number]; strokeWidth: number; iterations: number }
> = {
	highlight: { padding: [2, 6], strokeWidth: 1.5, iterations: 2 },
	underline: { padding: 2, strokeWidth: 2, iterations: 1 },
	box: { padding: 6, strokeWidth: 1.4, iterations: 2 },
	circle: { padding: 6, strokeWidth: 1.6, iterations: 1 },
	strike: { padding: 2, strokeWidth: 1.6, iterations: 1 },
	bracket: { padding: 2, strokeWidth: 1.5, iterations: 1 }
};

const generator = rough.generator();

/** FNV-1a, folded to a positive 31-bit int (roughjs treats seed 0 as "random"). */
export function seedOf(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
	return h >>> 1 || 1;
}

const round = (d: string) =>
	d.replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n) * 100) / 100));

export function drawMark(kind: MarkKind, opts: MarkOptions = {}): MarkDrawing {
	const d = DEFAULTS[kind];
	const w = opts.w ?? 100;
	const h = opts.h ?? 20;
	const iterations = opts.iterations ?? d.iterations;
	const p = opts.padding ?? d.padding;
	const [py, px] = typeof p === 'number' ? [p, p] : p;
	const base = seedOf(`${kind}:${opts.seed ?? ''}`);
	// Each stroke gets its own seed so repeated strokes differ (rough-notation shares one randomizer).
	const o = (i: number, double = false) => ({
		seed: (base + i * 7919) % 0x7fffffff || 1,
		maxRandomnessOffset: 2,
		roughness: kind === 'highlight' ? 3 : 1.5,
		bowing: 1,
		curveFitting: 0.95,
		curveStepCount: 9,
		disableMultiStroke: !double
	});

	// How far the drawing reaches past the element on each side, before the bleed.
	let reach: [number, number, number, number] = [0, 0, 0, 0];
	const drawables = [];
	switch (kind) {
		case 'highlight':
		case 'strike':
		case 'underline': {
			const y = kind === 'underline' ? h + py : h / 2;
			if (kind === 'underline') reach = [0, 0, py, 0];
			for (let i = 0; i < iterations; i++)
				drawables.push(i % 2 ? generator.line(w, y, 0, y, o(i)) : generator.line(0, y, w, y, o(i)));
			break;
		}
		case 'box':
			reach = [py, px, py, px];
			for (let i = 0; i < iterations; i++)
				drawables.push(generator.rectangle(-px, -py, w + 2 * px, h + 2 * py, o(i)));
			break;
		case 'circle': {
			reach = [py, px, py, px];
			const full = Math.floor(iterations / 2);
			for (let i = 0; i < iterations - full; i++)
				drawables.push(generator.ellipse(w / 2, h / 2, w + 2 * px, h + 2 * py, o(i, i < full)));
			break;
		}
		case 'bracket': {
			const [lx, rx, ty, by] = [-2 * px, w + 2 * px, -2 * py, h + 2 * py];
			const points: Record<Bracket, [number, number][]> = {
				bottom: [
					[lx, h],
					[lx, by],
					[rx, by],
					[rx, h]
				],
				top: [
					[lx, 0],
					[lx, ty],
					[rx, ty],
					[rx, 0]
				],
				left: [
					[0, ty],
					[lx, ty],
					[lx, by],
					[0, by]
				],
				right: [
					[w, ty],
					[rx, ty],
					[rx, by],
					[w, by]
				]
			};
			const sides = opts.brackets ?? ['right'];
			reach = [
				sides.some((s) => s !== 'bottom') ? 2 * py : 0,
				sides.some((s) => s !== 'left') ? 2 * px : 0,
				sides.some((s) => s !== 'top') ? 2 * py : 0,
				sides.some((s) => s !== 'right') ? 2 * px : 0
			];
			sides.forEach((s, i) => drawables.push(generator.linearPath(points[s], o(i))));
			break;
		}
	}

	const inset = reach.map((r) => r + BLEED) as MarkDrawing['inset'];
	const [t, r, b, l] = inset;
	return {
		viewBox: `${-l} ${-t} ${w + l + r} ${h + t + b}`,
		inset,
		paths: drawables.flatMap((dr) => generator.toPaths(dr).map((path) => round(path.d))),
		strokeWidth: kind === 'highlight' ? h * 0.95 : (opts.strokeWidth ?? d.strokeWidth),
		scaleStroke: kind === 'highlight'
	};
}

/** The drawing as a standalone SVG document (for mask images and server-rendered HTML). */
export function markSvg(m: MarkDrawing, stroke = 'currentColor', attrs = ''): string {
	const vector = m.scaleStroke ? '' : ' vector-effect="non-scaling-stroke"';
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${m.viewBox}" preserveAspectRatio="none" fill="none"` +
		` stroke="${stroke}" stroke-width="${m.strokeWidth}" aria-hidden="true"${attrs ? ' ' + attrs : ''}>` +
		m.paths.map((d) => `<path d="${d}"${vector}/>`).join('') +
		'</svg>'
	);
}

/** CSS placing the SVG over its (position: relative) element. */
export function markStyle(m: MarkDrawing): string {
	const [t, r, b, l] = m.inset;
	return (
		`position:absolute;top:${-t}px;left:${-l}px;width:calc(100% + ${l + r}px);` +
		`height:calc(100% + ${t + b}px);overflow:visible;pointer-events:none`
	);
}
