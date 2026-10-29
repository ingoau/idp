<!-- New password + confirm, with the live checklist (length, breach check, match). -->
<script lang="ts">
	import { Check, X, Minus } from '@lucide/svelte';

	let {
		minLength = 12,
		checkBreached = true,
		breached = false,
		error = null,
		autofocus = false,
		// eslint-disable-next-line no-useless-assignment -- a $bindable default, written below
		valid = $bindable(false)
	}: {
		minLength?: number;
		checkBreached?: boolean;
		breached?: boolean;
		error?: string | null;
		autofocus?: boolean;
		valid?: boolean;
	} = $props();

	let pw = $state('');
	let again = $state('');
	let changedSinceBreach = $state(false);
	const long = $derived(pw.length >= minLength);
	const match = $derived(again.length > 0 && pw === again);
	$effect(() => {
		valid = long && match;
	});
	const breachState = $derived(breached && !changedSinceBreach ? 'bad' : long ? 'later' : 'idle');
</script>

{#snippet item(state: 'ok' | 'bad' | 'idle', text: string)}
	<li
		class="flex items-center gap-2 {state === 'ok'
			? 'text-ink-2'
			: state === 'bad'
				? 'text-danger'
				: 'text-muted'}"
	>
		{#if state === 'ok'}<Check
				class="size-3.5 text-ok"
				strokeWidth={2.5}
			/>{:else if state === 'bad'}<X class="size-3.5" strokeWidth={2.5} />{:else}<Minus
				class="size-3.5 text-faint"
			/>{/if}
		{text}
	</li>
{/snippet}

<label class="idp-label" for="pw">New password</label>
<!-- svelte-ignore a11y_autofocus -->
<input
	id="pw"
	name="password"
	type="password"
	class="idp-input !py-3"
	autocomplete="new-password"
	bind:value={pw}
	oninput={() => (changedSinceBreach = true)}
	required
	{autofocus}
	aria-invalid={!!error}
/>
<label class="idp-label mt-4" for="pw2">Type it again</label>
<input
	id="pw2"
	name="confirm"
	type="password"
	class="idp-input !py-3"
	autocomplete="new-password"
	bind:value={again}
	required
/>
<ul class="mt-3 space-y-1 text-[0.8rem]">
	{@render item(long ? 'ok' : 'idle', `At least ${minLength} characters`)}
	{#if checkBreached}
		{@render item(
			breachState === 'bad' ? 'bad' : 'idle',
			breachState === 'bad'
				? 'That one is in a known data breach'
				: breachState === 'later'
					? 'Not in a known data breach (checked when you save)'
					: 'Not in a known data breach'
		)}
	{/if}
	{@render item(match ? 'ok' : again && !pw.startsWith(again) ? 'bad' : 'idle', 'Both boxes match')}
</ul>
{#if error && !breached}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>{/if}
