<!-- Six boxes (3 + 3) for one-time codes. A plain input underneath keeps it working without JS. -->
<script lang="ts">
	import { PinInput, REGEXP_ONLY_DIGITS } from 'bits-ui';
	import { onMount } from 'svelte';

	let {
		name = 'code',
		value = $bindable(''),
		autofocus = false,
		invalid = false,
		onComplete
	}: { name?: string; value?: string; autofocus?: boolean; invalid?: boolean; onComplete?: (v: string) => void } = $props();
	let hydrated = $state(false);
	onMount(() => (hydrated = true));
</script>

{#if hydrated}
	<PinInput.Root
		bind:value
		{name}
		maxlength={6}
		pattern={REGEXP_ONLY_DIGITS}
		inputmode="numeric"
		autocomplete="one-time-code"
		onComplete={(v: string) => onComplete?.(v)}
		class="flex items-center justify-center gap-2"
		aria-invalid={invalid}
		{autofocus}
	>
		{#snippet children({ cells })}
			<div class="flex gap-2">
				{#each cells.slice(0, 3) as cell, i (i)}
					{@render box(cell)}
				{/each}
			</div>
			<span class="w-3"></span>
			<div class="flex gap-2">
				{#each cells.slice(3, 6) as cell, i (i)}
					{@render box(cell)}
				{/each}
			</div>
		{/snippet}
	</PinInput.Root>
{:else}
	<!-- svelte-ignore a11y_autofocus -->
	<input
		{name}
		class="idp-input text-center font-mono text-xl tracking-[0.5em]"
		inputmode="numeric"
		autocomplete="one-time-code"
		maxlength="6"
		pattern="\d{6}"
		{autofocus}
		aria-label="6-digit code"
	/>
{/if}

{#snippet box(cell: { char?: string | null; isActive: boolean; hasFakeCaret: boolean })}
	<PinInput.Cell
		{cell}
		class="relative flex size-12 items-center justify-center rounded-[12px] border bg-card text-xl font-semibold transition-all {cell.isActive
			? 'border-ring ring-3 ring-ring/35'
			: invalid
				? 'border-danger'
				: 'border-line'}"
	>
		{cell.char ?? ''}
		{#if cell.hasFakeCaret}<span class="absolute h-5 w-px animate-pulse bg-ink"></span>{/if}
	</PinInput.Cell>
{/snippet}
