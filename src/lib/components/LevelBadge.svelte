<script lang="ts">
	let { level }: { level: 'basic' | 'mfa' | 'strong' | string } = $props();
	const cls = $derived(
		level === 'strong'
			? 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300'
			: level === 'mfa'
				? 'bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300'
				: 'bg-field text-ink-2'
	);
</script>

<span class="inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium {cls}"
	>{level}</span
>
