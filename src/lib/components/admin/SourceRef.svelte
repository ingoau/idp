<!-- Where something is defined in config: `clients/media.yaml:12`. -->
<script lang="ts">
	import { FileText } from '@lucide/svelte';
	let {
		source,
		class: klass = ''
	}: { source: { file: string; line: number } | null | undefined; class?: string } = $props();
</script>

{#if source}
	<span
		class="inline-flex items-center gap-1.5 font-mono text-xs text-muted {klass}"
		title="Defined in config.d/{source.file}, line {source.line}"
	>
		<FileText class="size-3.5 shrink-0" />{source.file}:{source.line}
	</span>
{/if}
