<script lang="ts">
	import type { Snippet } from 'svelte';
	let {
		tone = 'neutral',
		children,
		class: klass = ''
	}: { tone?: 'neutral' | 'ok' | 'warn' | 'danger'; children: Snippet; class?: string } = $props();
	const cls = $derived(
		{
			neutral: 'bg-field text-ink-2',
			ok: 'bg-green-50 text-green-800 dark:bg-green-500/15 dark:text-green-300',
			warn: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
			danger: 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300'
		}[tone]
	);
</script>

<span
	class="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap {cls} {klass}"
>
	{@render children()}
</span>
