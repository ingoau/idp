<script lang="ts">
	import PortalShell from '#lib/components/PortalShell.svelte';
	let { data, children } = $props();
</script>

<PortalShell
	brand={data.brand.name}
	user={data.user}
	isAdmin={data.isAdmin}
	requestCount={data.requestCount}
	securityDot={!!data.nudge}
>
	{@render children()}
</PortalShell>
