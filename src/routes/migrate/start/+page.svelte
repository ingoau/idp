<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import { KeyRound } from '@lucide/svelte';
	import { signInOnOldHost } from '../client.ts';

	let { data } = $props();
	let form = $state<HTMLFormElement>();
	let busy = $state(false);
	let message = $state('');

	onMount(() => {
		// Give the page a moment to paint so people see where they're going.
		if (data.stage === 'handoff') setTimeout(() => form?.requestSubmit(), 600);
	});

	async function signIn() {
		busy = true;
		message = '';
		try {
			await signInOnOldHost();
			await invalidateAll();
		} catch (e) {
			message = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if data.stage === 'handoff'}
	<AuthShell title="Moving you over" context={{ kind: 'doodle', doodle: 'door' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">Taking you to <Mark type="highlight">{data.newHost}</Mark></h1>
			<p class="mt-2 text-ink-2">One moment, {data.name}. You’ll make a passkey for the new address there.</p>
		{/snippet}
		<form bind:this={form} method="POST" action={data.action} class="mt-6">
			<input type="hidden" name="code" value={data.code} />
			<input type="hidden" name="state" value={data.state} />
			<Button type="submit" variant="primary" block size="lg">Continue to {data.newHost}</Button>
		</form>
	</AuthShell>
{:else if data.stage === 'signin'}
	<AuthShell title="Sign in to move over" context={{ kind: 'doodle', doodle: 'key' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">We’ve <Mark type="underline">moved</Mark></h1>
			<p class="mt-2 text-ink-2">
				Sign in with the passkey you used on {data.oldHost}, and we’ll help you make one for <span class="font-semibold text-ink">{data.newHost}</span>.
			</p>
		{/snippet}
		<div class="mt-6 space-y-3">
			<Button variant="primary" block size="lg" loading={busy} onclick={signIn}>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				Sign in with a passkey
			</Button>
			{#if message}<p class="text-sm text-danger" role="alert">{message}</p>{/if}
			<p class="idp-hint">Lost your passkey? Ask whoever runs this for a setup link.</p>
		</div>
	</AuthShell>
{:else}
	<AuthShell title="Nothing to do" context={{ kind: 'doodle', doodle: 'wave' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">You’re all set</h1>
			<p class="mt-2 text-ink-2">Your passkeys keep working at {data.newHost}.</p>
		{/snippet}
		<div class="mt-6"><Button href={data.newUrl} variant="primary" block size="lg">Go to {data.newHost}</Button></div>
	</AuthShell>
{/if}
