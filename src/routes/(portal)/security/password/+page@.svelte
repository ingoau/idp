<script lang="ts">
	import { enhance } from '$app/forms';
	import { Check, Minus, X } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import SetupShell from '#lib/components/portal/SetupShell.svelte';

	let { data, form } = $props();
	let pw = $state('');
	let again = $state('');
	let busy = $state(false);
	const f = $derived(form as { error?: string; breached?: boolean } | null);

	const checks = $derived([
		{
			label: `At least ${data.rules.min} characters`,
			state: pw.length >= data.rules.min ? 'ok' : pw ? 'no' : 'todo'
		},
		...(data.rules.breached
			? [{ label: 'Not in a known data breach', state: f?.breached ? 'no' : 'todo' }]
			: []),
		{ label: 'Both boxes match', state: again && pw === again ? 'ok' : again ? 'no' : 'todo' }
	]);
	const ready = $derived(
		pw.length >= data.rules.min && pw.length <= data.rules.max && pw === again
	);
</script>

<SetupShell title={data.has ? 'Pick a new password' : 'Set a password'}>
	{#snippet lead()}A long phrase is easier to remember than a short jumble.{/snippet}
	<form
		method="POST"
		use:enhance={() => {
			busy = true;
			return async ({ update }) => {
				busy = false;
				await update({ reset: false });
			};
		}}
	>
		<label class="idp-label" for="pw">{data.has ? 'New password' : 'Password'}</label>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			id="pw"
			name="password"
			type="password"
			class="idp-input"
			bind:value={pw}
			autocomplete="new-password"
			maxlength={data.rules.max}
			autofocus
			required
		/>
		<label class="idp-label mt-4" for="again">Type it again</label>
		<input
			id="again"
			name="again"
			type="password"
			class="idp-input"
			bind:value={again}
			autocomplete="new-password"
			maxlength={data.rules.max}
			required
		/>
		<ul class="mt-4 flex flex-col gap-1.5 text-[0.8rem]">
			{#each checks as c (c.label)}
				<li
					class="flex items-center gap-2 {c.state === 'ok'
						? 'text-ink-2'
						: c.state === 'no'
							? 'text-danger'
							: 'text-muted'}"
				>
					{#if c.state === 'ok'}<Check class="size-3.5 text-ok" />{:else if c.state === 'no'}<X
							class="size-3.5"
						/>{:else}<Minus class="size-3.5 text-faint" />{/if}
					{c.label}
				</li>
			{/each}
		</ul>
		{#if f?.error}<p class="mt-3 text-sm text-danger" role="alert">{f.error}</p>{/if}
		<Button
			type="submit"
			variant="primary"
			size="lg"
			block
			class="mt-5"
			loading={busy}
			disabled={!ready}
		>
			Save password
		</Button>
	</form>
	<p class="mt-4 text-center text-sm"><a class="idp-link" href={data.returnTo}>Cancel</a></p>
</SetupShell>
