<script lang="ts">
	import FlowPage from '#lib/flow/FlowPage.svelte';
	let { data, form } = $props();
</script>

<FlowPage {data} {form} />
