<!--
	Hand-drawn marks, always with the same meaning:
	highlight = you are here · underline = needs doing · box = copy this (shown once)
	circle = new · strike = gone · bracket = these belong together
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { annotate } from 'rough-notation';
	import type { RoughAnnotation } from 'rough-notation/lib/model';

	type Kind = 'highlight' | 'underline' | 'box' | 'circle' | 'strike' | 'bracket';
	let {
		type = 'highlight',
		show = true,
		color,
		padding,
		strokeWidth,
		brackets,
		class: klass = '',
		block = false,
		children
	}: {
		type?: Kind;
		show?: boolean;
		color?: string;
		padding?: number | [number, number];
		strokeWidth?: number;
		brackets?: ('left' | 'right' | 'top' | 'bottom')[];
		class?: string;
		block?: boolean;
		children: Snippet;
	} = $props();

	const VAR: Record<Kind, string> = {
		highlight: '--idp-highlight',
		underline: '--idp-todo',
		box: '--idp-ink-2',
		circle: '--idp-accent',
		strike: '--idp-muted',
		bracket: '--idp-muted'
	};

	let el: HTMLSpanElement;
	let mounted = $state(false);
	let annotation: RoughAnnotation | undefined;

	function draw() {
		annotation?.remove();
		annotation = undefined;
		if (!show || !el) return;
		const css = getComputedStyle(document.documentElement).getPropertyValue(VAR[type]).trim();
		annotation = annotate(el, {
			type: type === 'strike' ? 'strike-through' : type,
			color: color ?? (css || '#ffcc59'),
			animate: false,
			iterations: type === 'highlight' ? 2 : type === 'box' ? 2 : 1,
			multiline: type === 'highlight' || type === 'underline' || type === 'strike',
			padding:
				padding ?? (type === 'highlight' ? [2, 6] : type === 'circle' ? 6 : type === 'box' ? 6 : 2),
			strokeWidth:
				strokeWidth ??
				(type === 'underline'
					? 2
					: type === 'circle'
						? 1.6
						: type === 'box'
							? 1.4
							: type === 'strike'
								? 1.6
								: 1.5),
			brackets
		});
		annotation.show();
	}

	onMount(() => {
		mounted = true;
		draw();
		const mq = matchMedia('(prefers-color-scheme: dark)');
		const onScheme = () => draw();
		mq.addEventListener('change', onScheme);
		document.fonts?.ready.then(() => draw());
		return () => {
			mq.removeEventListener('change', onScheme);
			annotation?.remove();
		};
	});

	$effect(() => {
		void show;
		void type;
		if (mounted) draw();
	});

	const fallback = $derived(
		show && !mounted
			? {
					highlight: 'idp-mark-fallback-highlight',
					underline: 'idp-mark-fallback-underline',
					box: 'idp-mark-fallback-box',
					circle: 'idp-mark-fallback-circle',
					strike: 'idp-mark-fallback-strike',
					bracket: ''
				}[type]
			: ''
	);
</script>

<span class="relative {block ? 'block' : 'inline-block'}"
	><span bind:this={el} class="{block ? 'block' : 'inline-block'} {fallback} {klass}"
		>{@render children()}</span
	></span
>
