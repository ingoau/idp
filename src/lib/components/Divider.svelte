<script lang="ts">
	let { label }: { label: string } = $props();
</script>

<div class="my-4 flex items-center gap-3 text-xs text-faint">
	<span class="h-px flex-1 bg-line"></span>
	<span>{label}</span>
	<span class="h-px flex-1 bg-line"></span>
</div>
