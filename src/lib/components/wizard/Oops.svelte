<!-- "Something went wrong" with a reference code, for anyone who isn't an admin (and for unknown errors). -->
<script lang="ts">
	import { page } from '$app/state';
	import AuthShell from '../AuthShell.svelte';
	import Button from '../Button.svelte';
	import CopyField from '../CopyField.svelte';
	import SignedInAs from '../SignedInAs.svelte';

	let {
		refCode = null,
		app = null,
		activityHref = null
	}: {
		refCode?: string | null;
		app?: { name: string; icon?: string; iconUrl?: string } | null;
		activityHref?: string | null;
	} = $props();
	const brand = $derived((page.data as { brand?: { name: string } }).brand?.name ?? 'idp');
	const me = $derived((page.data as { me?: { username: string; admin: boolean } | null }).me);
</script>

<AuthShell
	title="Something went wrong"
	context={app
		? {
				kind: 'app-doodle',
				doodle: 'tangle',
				title: app.name,
				icon: app.icon,
				iconUrl: app.iconUrl
			}
		: { kind: 'doodle', doodle: 'tangle' }}
>
	{#snippet lead()}
		{app ? `We couldn’t finish signing you in to ${app.name}.` : 'That didn’t work on our side.'} It’s
		not something you did. If it keeps happening, {refCode
			? `send this code to whoever runs ${brand}.`
			: `let whoever runs ${brand} know.`}
	{/snippet}
	{#if refCode}
		<div class="mx-auto mb-6 w-fit"><CopyField value={refCode} /></div>
	{/if}
	<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
	{#snippet footer()}
		{#if activityHref}<a class="idp-link" href={activityHref}>View in Activity</a> ·{/if}
		{#if me}<SignedInAs username={me.username} admin={me.admin} />{:else}<a
				class="idp-link"
				href="/signin"
			>
				Sign in
			</a>{/if}
	{/snippet}
</AuthShell>
