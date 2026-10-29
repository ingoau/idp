<script lang="ts">
	import Oops from '#lib/components/wizard/Oops.svelte';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
</script>

<Oops refCode={data.ref} app={data.app} activityHref={data.activity} />
