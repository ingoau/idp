<!-- "Unlocked · 12 min" while the sudo window is open. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { LockOpen } from '@lucide/svelte';
	let { until }: { until: number } = $props();
	let now = $state(Date.now());
	onMount(() => {
		const t = setInterval(() => (now = Date.now()), 15_000);
		return () => clearInterval(t);
	});
	$effect(() => {
		void until;
		now = Date.now();
	});
	const mins = $derived(until ? Math.ceil((until - now) / 60e3) : 0);
</script>

{#if mins > 0}
	<span
		class="inline-flex h-7 items-center gap-1.5 rounded-full bg-green-50 px-2.5 text-xs font-medium text-green-800 dark:bg-green-500/15 dark:text-green-300"
		title="Sensitive actions won’t ask for your passkey until this runs out"
	>
		<LockOpen class="size-3.5" /> Unlocked · {mins} min
	</span>
{/if}
