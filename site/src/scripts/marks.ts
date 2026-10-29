// Hand-drawn marks, same meanings as in the app:
// highlight = you are here · underline = needs doing · box = copy this · circle = new.
import { annotate } from 'rough-notation';

type Kind = 'highlight' | 'underline' | 'box' | 'circle';
const COLOR: Record<Kind, string> = {
	highlight: '--idp-highlight',
	underline: '--idp-todo',
	box: '--idp-ink-2',
	circle: '--idp-accent'
};

let drawn: { remove(): void }[] = [];

function draw() {
	for (const a of drawn) a.remove();
	drawn = [];
	const css = getComputedStyle(document.documentElement);
	const targets: [HTMLElement, Kind][] = [];
	document.querySelectorAll<HTMLElement>('.mark[data-mark]').forEach((el) => {
		targets.push([el, el.dataset.mark as Kind]);
	});
	const current = document.querySelector<HTMLElement>('nav.sidebar a[aria-current="page"] > span');
	if (current) targets.push([current, 'highlight']);
	for (const [el, kind] of targets) {
		if (!el.offsetParent && el.getClientRects().length === 0) continue; // hidden (e.g. mobile menu closed)
		const a = annotate(el, {
			type: kind,
			color: css.getPropertyValue(COLOR[kind]).trim() || '#ffcc59',
			animate: false,
			iterations: kind === 'highlight' || kind === 'box' ? 2 : 1,
			multiline: kind === 'highlight' || kind === 'underline',
			padding: kind === 'highlight' ? [2, 6] : kind === 'circle' ? 7 : kind === 'box' ? 8 : 2,
			strokeWidth: kind === 'underline' ? 2.2 : kind === 'circle' ? 1.6 : kind === 'box' ? 1.5 : 1.5
		});
		a.show();
		el.dataset.marked = '';
		drawn.push(a);
	}
}

let timer: number | undefined;
const redraw = () => {
	clearTimeout(timer);
	timer = window.setTimeout(draw, 60);
};

document.fonts?.ready.then(draw) ?? draw();
new MutationObserver(redraw).observe(document.documentElement, {
	attributes: true,
	attributeFilter: ['data-theme']
});
window.addEventListener('resize', redraw);
// The mobile menu reveals the sidebar later.
document.addEventListener('click', (e) => {
	if ((e.target as Element)?.closest?.('starlight-menu-button, button[aria-controls]'))
		setTimeout(draw, 50);
});
