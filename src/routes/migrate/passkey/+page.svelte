<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import { KeyRound, Check } from '@lucide/svelte';
	import { createNewHostPasskey } from '../client.ts';

	let { data } = $props();
	let busy = $state(false);
	let message = $state('');

	async function create() {
		busy = true;
		message = '';
		try {
			await createNewHostPasskey();
			await invalidateAll();
		} catch (e) {
			message = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if data.stage === 'restart'}
	<AuthShell title="Start again" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">Let’s try that again</h1>
			<p class="mt-2 text-ink-2">{data.error ?? 'Start from the old address so we know it’s you.'}</p>
		{/snippet}
		<div class="mt-6"><Button href={data.restart} variant="primary" block size="lg">Start again</Button></div>
	</AuthShell>
{:else if data.keys.length}
	<AuthShell title="Ready for the new address" context={{ kind: 'doodle', doodle: 'keys' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">You’re <Mark type="highlight">ready</Mark>, {data.name}</h1>
			<p class="mt-2 text-ink-2">
				{#if data.phase === 'prepare'}
					Your passkey for {data.newHost} is saved. Keep signing in as usual; it takes over when we switch.
				{:else}
					Your passkey for {data.newHost} is saved. Use it from now on.
				{/if}
			</p>
		{/snippet}
		<ul class="idp-card idp-list mt-6 text-left">
			{#each data.keys as k (k.created_at)}
				<li class="flex items-center gap-3 px-4 py-3 text-sm"><Check class="size-4 text-accent" /> {k.name}</li>
			{/each}
		</ul>
		<div class="mt-5 space-y-2">
			<Button href={data.continueUrl} variant="primary" block size="lg">Continue to {data.continueHost}</Button>
			<Button variant="link" loading={busy} onclick={create}>Add one on another device</Button>
			{#if message}<p class="text-sm text-danger" role="alert">{message}</p>{/if}
		</div>
	</AuthShell>
{:else}
	<AuthShell title="Make a passkey for the new address" context={{ kind: 'doodle', doodle: 'key' }}>
		{#snippet lead()}
			<h1 class="idp-script text-[2.1rem] leading-tight">Hi {data.name}, we’re <Mark type="underline">moving</Mark></h1>
			<p class="mt-2 text-ink-2">
				Sign-in is moving to <span class="font-semibold text-ink">{data.newHost}</span>. Passkeys belong to an address, so make one for the new one now.
			</p>
		{/snippet}
		<div class="mt-6 space-y-3">
			<Button variant="primary" block size="lg" loading={busy} onclick={create}>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				Create passkey for {data.newHost}
			</Button>
			{#if message}<p class="text-sm text-danger" role="alert">{message}</p>{/if}
			<Button href={data.continueUrl} variant="link">Not now</Button>
		</div>
	</AuthShell>
{/if}
