<!-- "Got a spare?": straight after the first passkey, offer a second one or recovery codes. -->
<script lang="ts">
	import { KeyRound } from '@lucide/svelte';
	import AuthShell from '../AuthShell.svelte';
	import Button from '../Button.svelte';
	import SignedInAs from '../SignedInAs.svelte';
	import { createPasskey } from '#lib/passkey.ts';
	import { toast } from 'svelte-sonner';

	let {
		username,
		helper,
		next = '/'
	}: { username: string; helper?: string | null; next?: string } = $props();
	let busy = $state(false);
	let err = $state<string | null>(null);

	async function another() {
		busy = true;
		err = null;
		try {
			await createPasskey({ uv: 'preferred' });
			toast.success('Second passkey saved');
			location.href = next;
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<AuthShell title="Got a spare?" context={{ kind: 'doodle', doodle: 'keys' }}>
	{#snippet lead()}
		If you lose this device, a second passkey or a set of recovery codes gets you back in without
		bothering {helper ?? 'anyone'}.
	{/snippet}
	<Button variant="primary" size="lg" block loading={busy} onclick={another}>
		{#snippet icon()}<KeyRound class="size-4" />{/snippet}
		Add another passkey
	</Button>
	{#if err}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
	<Button href="/security?add=recovery" size="lg" block class="mt-3"
		>Save recovery codes instead</Button
	>
	<div class="mt-4 text-center text-sm"><a class="idp-link" href={next}>Skip for now</a></div>
	{#snippet footer()}<SignedInAs {username} />{/snippet}
</AuthShell>
