<!-- A titled portal section: heading (with optional count and right-hand action) above a card. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import Mark from '../Mark.svelte';

	let {
		title,
		count,
		id,
		note,
		action,
		children,
		class: klass = ''
	}: {
		title: string;
		count?: number;
		id?: string;
		note?: string;
		action?: Snippet;
		children: Snippet;
		class?: string;
	} = $props();
</script>

<section {id} class="mt-9 scroll-mt-6 first:mt-0 {klass}">
	<div class="mb-2.5 flex min-h-8 items-center justify-between gap-3">
		<h2 class="flex items-center gap-2.5 text-[0.95rem] font-semibold">
			{title}
			{#if count}<Mark type="circle" padding={[3, 7]}>
					<span class="text-sm font-bold">{count}</span>
				</Mark>{/if}
		</h2>
		{#if action}<div class="shrink-0">{@render action()}</div>{:else if note}<p
				class="hidden text-xs text-muted sm:block"
			>
				{note}
			</p>{/if}
	</div>
	{@render children()}
</section>
