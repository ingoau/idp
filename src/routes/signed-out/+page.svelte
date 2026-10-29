<script lang="ts">
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	let { data } = $props();
	const when = $derived.by(() => {
		if (!data.at) return '';
		const d = new Date(data.at);
		const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		return new Date().toDateString() === d.toDateString()
			? `at ${time} ${d.getHours() < 12 ? 'this morning' : d.getHours() < 18 ? 'this afternoon' : 'this evening'}`
			: `on ${d.toLocaleDateString()}`;
	});
</script>

{#if data.by}
	<AuthShell title="You’ve been signed out" context={{ kind: 'doodle', doodle: 'door' }}>
		{#snippet lead()}{data.by} signed you out on all your devices {when}. That usually happens after
			a lost phone or a security change.{/snippet}
		<Button href="/signin" variant="primary" size="lg" block>Sign in again</Button>
		{#snippet footer()}Not expecting this? Let {data.by} know.{/snippet}
	</AuthShell>
{:else}
	<AuthShell title="You’re signed out" context={{ kind: 'doodle', doodle: 'door' }}>
		{#snippet lead()}See you next time.{#if data.apps}&nbsp;We also signed you out of {data.apps}
				{data.apps === 1 ? 'app' : 'apps'} that support it.{/if}{/snippet}
		<Button href="/signin" variant="primary" size="lg" block>Sign in again</Button>
		{#snippet footer()}Some apps keep their own session until it expires. Close them if this is a
			shared computer.{/snippet}
	</AuthShell>
{/if}
