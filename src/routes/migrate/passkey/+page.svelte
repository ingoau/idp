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
	<AuthShell title="Let’s try that again" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}{data.error ?? 'Start from the old address so we know it’s you.'}{/snippet}
		<div><Button href={data.restart} variant="primary" block size="lg">Start again</Button></div>
	</AuthShell>
{:else if data.keys.length}
	<AuthShell title="You’re ready, {data.name}" context={{ kind: 'doodle', doodle: 'keys' }}>
		{#snippet lead()}
			Your passkey for <Mark type="highlight">{data.newHost}</Mark> is saved.
			{data.phase === 'prepare'
				? 'Keep signing in as usual; it takes over when we switch.'
				: 'Use it from now on.'}
		{/snippet}
		<ul class="idp-card idp-list">
			{#each data.keys as k (k.created_at)}
				<li class="flex items-center gap-3 px-4 py-3 text-sm">
					<Check class="size-4 text-accent" />
					{k.name}
				</li>
			{/each}
		</ul>
		<div class="mt-5 space-y-2 text-center">
			<Button href={data.continueUrl} variant="primary" block size="lg">
				Continue to {data.continueHost}
			</Button>
			<Button variant="link" loading={busy} onclick={create}>Add one on another device</Button>
			{#if message}<p class="text-sm text-danger" role="alert">{message}</p>{/if}
		</div>
	</AuthShell>
{:else}
	<AuthShell title="Hi {data.name}, we’re moving" context={{ kind: 'doodle', doodle: 'key' }}>
		{#snippet lead()}
			Sign-in is moving to <span class="font-semibold text-ink">{data.newHost}</span>. Passkeys
			belong to an address, so <Mark type="underline">make one for the new one</Mark> now.
		{/snippet}
		<div class="space-y-3">
			<Button variant="primary" block size="lg" loading={busy} onclick={create}>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				Create passkey for {data.newHost}
			</Button>
			{#if message}<p class="text-sm text-danger" role="alert">{message}</p>{/if}
			<Button href={data.continueUrl} variant="link">Not now</Button>
		</div>
	</AuthShell>
{/if}
