<!-- First-run wizard layout: a left rail with the steps, the current one highlighted. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Check } from '@lucide/svelte';
	import Mark from '../Mark.svelte';

	let {
		steps,
		current,
		title,
		lead,
		note,
		hue,
		brand = 'idp',
		children
	}: {
		steps: { key: string; label: string }[];
		current: string;
		title: string;
		lead?: Snippet;
		note?: Snippet;
		/** Re-draw marks when the preview colour changes. */
		hue?: number;
		/** The brand name, once there is one. */
		brand?: string;
		children: Snippet;
	} = $props();
	const idx = $derived(steps.findIndex((s) => s.key === current));
</script>

<svelte:head><title>{title} · first-run setup</title></svelte:head>

<div class="flex min-h-dvh flex-col md:flex-row">
	<aside
		class="flex shrink-0 flex-col gap-6 px-6 pt-8 pb-4 md:sticky md:top-0 md:h-dvh md:w-[220px] md:px-11 md:pt-10 md:pb-10"
	>
		<div>
			<div class="text-[0.95rem] font-bold">{brand}</div>
			<div class="idp-script -mt-0.5 text-[1.35rem] text-accent">first-run setup</div>
		</div>
		<ol class="flex flex-wrap gap-x-5 gap-y-2 text-[0.85rem] md:flex-col md:gap-y-3.5">
			{#each steps as s, i (s.key)}
				<li
					class="flex items-center gap-2.5 {i === idx
						? 'font-semibold text-ink'
						: i < idx
							? 'text-ink-2'
							: 'text-muted'}"
				>
					{#if i === idx}
						{#key hue}
							<Mark type="highlight" padding={[1, 4]}>
								<span class="mr-2 text-[0.75rem]">{i + 1}</span>{s.label}
							</Mark>
						{/key}
					{:else}
						<span class="w-3 text-[0.75rem]">
							{#if i < idx}<Check class="size-3.5 text-ok" strokeWidth={2.5} />{:else}{i + 1}{/if}
						</span>
						{s.label}
					{/if}
				</li>
			{/each}
		</ol>
		{#if note}
			<p class="mt-auto hidden max-w-[160px] text-[0.75rem] leading-relaxed text-muted md:block">
				{@render note()}
			</p>
		{/if}
	</aside>
	<main class="idp-page flex-1 px-6 pt-4 pb-16 md:px-4 md:pt-10">
		<div class="max-w-[468px]">
			<h1 class="idp-script text-[2.6rem] md:text-[2.9rem]">{title}</h1>
			{#if lead}<p class="mt-3 max-w-[420px] text-[0.9rem] leading-relaxed text-ink-2">
					{@render lead()}
				</p>{/if}
			<div class="mt-7">{@render children()}</div>
		</div>
		{#if note}
			<p class="mt-10 text-[0.75rem] leading-relaxed text-muted md:hidden">{@render note()}</p>
		{/if}
	</main>
</div>
