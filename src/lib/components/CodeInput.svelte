<!-- Six boxes (3 + 3) for one-time codes. A plain input underneath keeps it working without JS. -->
<script lang="ts">
	import { PinInput, REGEXP_ONLY_DIGITS, type PinInputCell } from 'bits-ui';
	import { onMount } from 'svelte';

	let {
		name = 'code',
		value = $bindable(''),
		autofocus = false,
		invalid = false,
		label = '6-digit code',
		labelledby,
		describedby,
		onComplete,
		class: klass = 'mx-auto'
	}: {
		name?: string;
		value?: string;
		autofocus?: boolean;
		invalid?: boolean;
		/** Accessible name (ignored when `labelledby` is set). */
		label?: string;
		labelledby?: string;
		/** Id(s) of the hint or error text for this code. */
		describedby?: string;
		onComplete?: (v: string) => void;
		/** Extra classes for the row of boxes (defaults to centred). */
		class?: string;
	} = $props();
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
		class="{klass} flex w-full max-w-[22rem] items-center justify-center gap-2"
		aria-label={labelledby ? undefined : label}
		aria-labelledby={labelledby}
		aria-describedby={describedby || undefined}
		aria-invalid={invalid || undefined}
		{autofocus}
	>
		{#snippet children({ cells })}
			<div class="flex min-w-0 flex-1 basis-0 justify-end gap-1.5 sm:gap-2">
				{#each cells.slice(0, 3) as cell, i (i)}
					{@render box(cell)}
				{/each}
			</div>
			<span class="w-1 shrink-0 sm:w-3" aria-hidden="true"></span>
			<div class="flex min-w-0 flex-1 basis-0 justify-start gap-1.5 sm:gap-2">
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
		aria-label={labelledby ? undefined : label}
		aria-labelledby={labelledby}
		aria-describedby={describedby || undefined}
		aria-invalid={invalid || undefined}
	/>
{/if}

{#snippet box(cell: PinInputCell)}
	<PinInput.Cell
		{cell}
		class="relative flex aspect-square min-w-0 max-w-12 flex-1 items-center justify-center rounded-[12px] border bg-card text-xl font-semibold transition-all {cell.isActive
			? 'border-[var(--idp-focus)] ring-3 ring-ring/35'
			: invalid
				? 'border-danger'
				: 'border-line'}"
	>
		{cell.char ?? ''}
		{#if cell.hasFakeCaret}<span class="absolute h-5 w-px bg-ink motion-safe:animate-pulse"
			></span>{/if}
	</PinInput.Cell>
{/snippet}
