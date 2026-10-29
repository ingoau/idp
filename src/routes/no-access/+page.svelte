<script lang="ts">
	import { page } from '$app/state';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import SignedInAs from '#lib/components/SignedInAs.svelte';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
	const me = $derived(page.data.me);
</script>

<AuthShell
	title="Not this one"
	context={data.app
		? {
				kind: 'app-doodle',
				icon: data.app.icon,
				iconUrl: data.app.iconUrl,
				title: data.app.name,
				doodle: 'lock'
			}
		: { kind: 'doodle', doodle: 'lock' }}
>
	{#snippet lead()}
		Your account doesn’t have access to {data.app?.name ?? 'that app'}. If you think it should, ask
		whoever runs {data.brand.name}.
	{/snippet}
	<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
	{#snippet footer()}
		{#if me}<SignedInAs username={me.username} admin={me.admin} />{:else}<a
				class="idp-link"
				href="/signin">Sign in</a
			>{/if}
	{/snippet}
</AuthShell>
