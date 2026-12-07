<!-- Friendly error pages: 404 "Nothing here", 410 expired sign-in, 403, and everything else
     as "Something went wrong" with a reference code. -->
<script lang="ts">
	import { page } from '$app/state';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import SignedInAs from '#lib/components/SignedInAs.svelte';
	import Oops from '#lib/components/wizard/Oops.svelte';

	const me = $derived((page.data as { me?: { username: string; admin: boolean } | null }).me);
	const status = $derived(page.status);
	const message = $derived(page.error?.message ?? '');
</script>

{#snippet signedIn()}
	{#if me}<SignedInAs username={me.username} admin={me.admin} />{:else}<a
			class="idp-link"
			href="/signin"
		>
			Sign in
		</a>{/if}
{/snippet}

{#if status === 404}
	<AuthShell title="Nothing here" context={{ kind: 'doodle', doodle: 'search' }}>
		{#snippet lead()}That page doesn’t exist, or it moved. Not your fault.{/snippet}
		<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
		{#snippet footer()}{@render signedIn()}{/snippet}
	</AuthShell>
{:else if status === 410}
	<AuthShell title="That sign-in expired" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}
			Sign-in pages only last a little while, and this one has run out or was already used. Go back
			to the app and start again.
		{/snippet}
		<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
		{#snippet footer()}{@render signedIn()}{/snippet}
	</AuthShell>
{:else if status === 403}
	<AuthShell title="Not this one" context={{ kind: 'doodle', doodle: 'lock' }}>
		{#snippet lead()}{message && message !== 'Forbidden'
				? message
				: 'Your account can’t open this page.'}{/snippet}
		<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
		{#snippet footer()}{@render signedIn()}{/snippet}
	</AuthShell>
{:else if status === 400 && message && !page.error?.ref}
	<AuthShell title="That didn’t work" context={{ kind: 'doodle', doodle: 'question' }}>
		{#snippet lead()}{message}{/snippet}
		<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
		{#snippet footer()}{@render signedIn()}{/snippet}
	</AuthShell>
{:else}
	<Oops
		refCode={page.error?.ref ?? null}
		activityHref={me?.admin && page.error?.ref ? `/admin/activity?q=${page.error.ref}` : null}
	/>
{/if}
