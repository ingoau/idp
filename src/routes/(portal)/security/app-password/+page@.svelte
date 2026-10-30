<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import SetupShell from '#lib/components/portal/SetupShell.svelte';

	let { data, form } = $props();
	let busy = $state(false);
	let client = $state(data.selected ?? '');
	let name = $state('');
	const f = $derived(
		form as {
			error?: string;
			made?: { password: string; client: string; ldap: boolean; name: string; username: string };
		} | null
	);
	const made = $derived(f?.made ?? null);
	const clientName = $derived(data.clients.find((c) => c.key === client)?.name ?? '');

	function done() {
		if (/^https?:/.test(data.returnTo)) location.assign(data.returnTo);
		else void goto(data.returnTo, { invalidateAll: true });
	}
</script>

{#if made}
	<SetupShell title="Here’s your app password">
		{#snippet lead()}Type it into {made.client} instead of your normal sign-in. <Mark
				type="underline">You won’t see it again.</Mark
			>{/snippet}
		<CopyField value={made.password} />
		<div class="idp-card idp-list mt-5">
			<div class="px-4 py-3">
				<div class="text-sm font-semibold">For</div>
				<div class="text-xs text-muted">{made.client}{made.ldap ? ' · LDAP only' : ''}</div>
			</div>
			<div class="px-4 py-3">
				<div class="text-sm font-semibold">Username to use</div>
				<div class="font-mono text-xs text-muted select-all">{made.username}</div>
			</div>
			<div class="px-4 py-3">
				<div class="text-sm font-semibold">Name</div>
				<div class="text-xs text-muted">{made.name}</div>
			</div>
		</div>
		<Button variant="primary" size="lg" block class="mt-5" onclick={done}>Done</Button>
		<p class="mt-4 text-center text-sm text-muted">Revoke it later under Security</p>
	</SetupShell>
{:else}
	<SetupShell title="New app password">
		{#snippet lead()}For an app or device that can’t use passkeys, like a TV app. It only works for
			the app you pick.{/snippet}
		{#if data.clients.length}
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
				<label class="idp-label" for="client">App</label>
				<select id="client" name="client" class="idp-input" bind:value={client}>
					{#each data.clients as c (c.key)}<option value={c.key}
							>{c.name}{c.ldap && !/\(LDAP\)/i.test(c.name) ? ' (LDAP)' : ''}</option
						>{/each}
				</select>
				<label class="idp-label mt-4" for="name">Name</label>
				<input
					id="name"
					name="name"
					class="idp-input"
					bind:value={name}
					maxlength="60"
					placeholder="{clientName} on the living room TV"
					autocomplete="off"
				/>
				<p class="idp-hint">So you can tell it apart later.</p>
				{#if f?.error}<p class="mt-3 text-sm text-danger" role="alert">{f.error}</p>{/if}
				<Button type="submit" variant="primary" size="lg" block class="mt-5" loading={busy}
					>Make app password</Button
				>
			</form>
		{:else}
			<p class="text-center text-sm text-ink-2">None of your apps use app passwords.</p>
		{/if}
		<p class="mt-4 text-center text-sm"><button class="idp-link" onclick={done}>Cancel</button></p>
	</SetupShell>
{/if}
