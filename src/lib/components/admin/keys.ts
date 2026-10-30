// Single-key list shortcuts: j/k move, Enter opens, y/x approve/deny, / focuses search.
import { tinykeys } from 'tinykeys';
import { typing } from './ui.svelte.ts';

export interface ListKeys {
	count: () => number;
	index: () => number;
	set: (i: number) => void;
	open?: (i: number) => void;
	approve?: (i: number) => void;
	deny?: (i: number) => void;
	search?: () => void;
	extra?: Record<string, (e: KeyboardEvent) => void>;
}

export function listKeys(o: ListKeys) {
	const guard = (fn: (e: KeyboardEvent) => void) => (e: KeyboardEvent) => {
		if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
		fn(e);
	};
	const move = (d: number) =>
		guard((e) => {
			const n = o.count();
			if (!n) return;
			e.preventDefault();
			const cur = o.index();
			const next = cur < 0 ? (d > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, cur + d));
			o.set(next);
			// Move real focus to the row so screen readers follow the selection.
			const row = document.querySelector<HTMLElement>(`[data-row="${next}"]`);
			if (row) {
				if (!row.hasAttribute('tabindex')) row.tabIndex = -1;
				row.focus({ preventScroll: true });
				row.scrollIntoView({ block: 'nearest' });
			}
		});
	// Enter/y/x act on the selected row, unless focus sits on a control that
	// handles the key itself (a link, a button, a menu item…).
	const control =
		'a,button,[role=button],select,summary,[role=menuitem],input,textarea,[contenteditable]';
	const at = (fn?: (i: number) => void) =>
		guard((e) => {
			if ((e.target as HTMLElement | null)?.closest?.(control)) return;
			const i = o.index();
			if (!fn || i < 0 || i >= o.count()) return;
			e.preventDefault();
			fn(i);
		});
	const map: Record<string, (e: KeyboardEvent) => void> = {
		j: move(1),
		k: move(-1),
		Enter: at(o.open),
		y: at(o.approve),
		x: at(o.deny)
	};
	if (o.search)
		map['/'] = guard((e) => {
			e.preventDefault();
			o.search!();
		});
	for (const [k, fn] of Object.entries(o.extra ?? {})) map[k] = guard(fn);
	return tinykeys(window, map);
}
