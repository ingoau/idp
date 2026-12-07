<!--
	Hand-drawn marks, always with the same meaning:
	highlight = you are here · underline = needs doing · box = copy this (shown once)
	circle = new · strike = gone · bracket = these belong together
	Drawn on the server from a fixed seed (see src/lib/marks.ts): no flash or change on hydration.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { drawMark, markStyle, type Bracket, type MarkKind } from '#lib/marks.ts';

	let {
		type = 'highlight',
		show = true,
		color,
		padding,
		strokeWidth,
		brackets,
		seed,
		class: klass = '',
		block = false,
		children
	}: {
		type?: MarkKind;
		show?: boolean;
		color?: string;
		padding?: number | [number, number];
		strokeWidth?: number;
		brackets?: Bracket[];
		/** Vary the strokes between marks of the same type; the same seed draws the same mark. */
		seed?: string;
		class?: string;
		block?: boolean;
		children: Snippet;
	} = $props();

	const VAR: Record<MarkKind, string> = {
		highlight: '--idp-highlight',
		underline: '--idp-todo',
		box: '--idp-ink-2',
		circle: '--idp-accent',
		strike: '--idp-muted',
		bracket: '--idp-muted'
	};

	const mark = $derived(
		drawMark(type, {
			w: block ? 300 : 100,
			h: block ? 40 : 20,
			seed,
			padding,
			strokeWidth,
			brackets
		})
	);
</script>

<span class="relative {block ? 'block' : 'inline-block'}">
	{#if show}<svg
			viewBox={mark.viewBox}
			preserveAspectRatio="none"
			fill="none"
			stroke="currentColor"
			stroke-width={mark.strokeWidth}
			aria-hidden="true"
			style="{markStyle(mark)};color:{color ?? `var(${VAR[type]})`}"
		>
			{#each mark.paths as d, i (i)}<path
					{d}
					vector-effect={mark.scaleStroke ? undefined : 'non-scaling-stroke'}
				/>{/each}
		</svg>{/if}<span class="relative {block ? 'block' : 'inline-block'} {klass}">
		{@render children()}
	</span>
</span>
