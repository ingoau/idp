<!-- Centred "Setting up · Security" page used for adding passkeys, authenticator apps, recovery
     codes, passwords and app passwords. These pages can be reached mid-sign-in. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import AuthShell from '../AuthShell.svelte';
	import SignedInAs from '../SignedInAs.svelte';

	let {
		title,
		lead,
		children,
		wide = false
	}: { title: string; lead?: Snippet; children: Snippet; wide?: boolean } = $props();
	const me = $derived((page.data as { me?: { username: string; admin: boolean } | null }).me);
</script>

<AuthShell
	{title}
	{lead}
	{wide}
	context={{ kind: 'chip', label: 'Setting up', title: 'Security', glyph: 'shield' }}
>
	{@render children()}
	{#snippet footer()}
		{#if me}<SignedInAs username={me.username} admin={me.admin} />{/if}
	{/snippet}
</AuthShell>
