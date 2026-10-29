<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { KeyRound } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import SetupShell from '#lib/components/portal/SetupShell.svelte';
	import { createPasskey, supported } from '#lib/passkey.ts';

	let { data } = $props();
	let busy = $state(false);
	let err = $state<string | null>(null);
	let created = $state<{ id: string; name: string; synced: boolean } | null>(null);
	let name = $state('');

	const provider = $derived(created ? data.providers[created.id] : null);

	function leave() {
		if (/^https?:/.test(data.returnTo)) location.assign(data.returnTo);
		else void goto(data.returnTo, { invalidateAll: true });
	}

	async function make() {
		busy = true;
		err = null;
		try {
			if (!supported())
				throw new Error('This browser can’t make passkeys. Try another browser or device.');
			created = await createPasskey({ uv: data.uv });
			name = created.name;
			await invalidateAll();
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		if (!created) return;
		busy = true;
		if (name.trim() && name.trim() !== created.name)
			await fetch('/api/passkeys', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'rename', id: created.id, name: name.trim() })
			});
		leave();
	}
</script>

{#if created}
	<SetupShell title="Passkey made">
		{#snippet lead()}Your device saved it. Give it a name so you can tell it apart later.{/snippet}
		<form onsubmit={save}>
			<label class="idp-label" for="pk-name">Name</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				id="pk-name"
				class="idp-input"
				bind:value={name}
				maxlength="60"
				autofocus
				autocomplete="off"
			/>
			<p class="idp-hint">
				{#if created.synced}Saved in {provider ?? 'your password manager'}, so it’s on your other
					devices too.{:else}It stays on this device or key.{/if}
			</p>
			<Button type="submit" variant="primary" size="lg" block class="mt-5" loading={busy}
				>Save</Button
			>
		</form>
	</SetupShell>
{:else}
	<SetupShell title={data.count ? 'Add another passkey' : 'Make a passkey'}>
		{#snippet lead()}
			{data.uv === 'required'
				? 'Use a device that asks for your fingerprint, face or PIN.'
				: 'Your device will ask for your fingerprint, face or screen lock. Nothing to remember.'}
		{/snippet}
		<Button variant="primary" size="lg" block loading={busy} onclick={make}>
			{#snippet icon()}<KeyRound class="size-4" />{/snippet}
			Make a passkey
		</Button>
		{#if err}<p class="mt-3 text-center text-sm text-danger" role="alert">{err}</p>{/if}
		<p class="mt-4 text-center text-sm"><button class="idp-link" onclick={leave}>Cancel</button></p>
	</SetupShell>
{/if}
