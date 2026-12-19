<!-- A value shown once, boxed with the hand-drawn "copy this" mark. -->
<script lang="ts">
	import Mark from './Mark.svelte';
	import { toast } from 'svelte-sonner';

	let {
		value,
		display,
		mono = true,
		boxed = true,
		size = 'md',
		label = 'Copy',
		wrap = false
	}: {
		value: string;
		display?: string;
		mono?: boolean;
		boxed?: boolean;
		size?: 'sm' | 'md';
		label?: string;
		/** Wrap long values instead of truncating them. */
		wrap?: boolean;
	} = $props();
	let copied = $state(false);

	async function copy() {
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			toast.success('Copied');
			setTimeout(() => (copied = false), 1500);
		} catch {
			toast.error('Couldn’t copy. Select it and copy by hand.');
		}
	}
</script>

{#snippet inner()}
	<span
		class="flex w-full items-center gap-3 rounded-[10px] bg-field/60 {size === 'sm'
			? 'px-3 py-1.5'
			: 'px-4 py-2.5'}"
	>
		<span
			class="min-w-0 flex-1 {wrap ? 'break-words' : 'truncate'} {mono ? 'font-mono' : ''} {size ===
			'sm'
				? 'text-[0.8rem]'
				: 'text-[0.95rem]'}"
			title={value}
		>
			{display ?? value}
		</span>
		<button
			type="button"
			onclick={copy}
			class="shrink-0 rounded-[9px] border border-line bg-card px-3 py-1 text-sm font-semibold hover:border-faint"
		>
			{#key copied}<span class="inline-block {copied ? 'idp-pop' : ''}">
					{copied ? 'Copied' : label}
				</span>{/key}
		</button>
	</span>
{/snippet}

{#if boxed}
	<Mark type="box" block padding={4}>{@render inner()}</Mark>
{:else}
	{@render inner()}
{/if}
