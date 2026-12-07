<script lang="ts">
	// Icons come from the server's selfh.st cache (/icons/<name>), never from a CDN directly.
	let {
		icon,
		url,
		name,
		size = 40,
		class: klass = ''
	}: { icon?: string; url?: string; name: string; size?: number; class?: string } = $props();
	let failed = $state(false);
	let img = $state<HTMLImageElement>();
	// No onerror attribute: Svelte renders it inline for SSR, which the CSP blocks.
	$effect(() => {
		if (!img) return;
		const el = img;
		if (el.complete && el.naturalWidth === 0) failed = true;
		const onErr = () => (failed = true);
		el.addEventListener('error', onErr);
		return () => el.removeEventListener('error', onErr);
	});
	const src = $derived(url ? `/icons/_url?u=${encodeURIComponent(url)}` : `/icons/${icon}`);
	const letter = $derived(name.trim()[0]?.toUpperCase() ?? '?');
</script>

{#if failed || (!icon && !url)}
	<span
		class="inline-flex shrink-0 items-center justify-center rounded-[22%] bg-field font-bold text-ink-2 {klass}"
		style="width:{size}px;height:{size}px;font-size:{size * 0.45}px"
	>
		{letter}
	</span>
{:else}
	<picture class="contents">
		{#if !url}<source srcset="{src}?variant=dark" media="(prefers-color-scheme: dark)" />{/if}
		<img
			{src}
			alt=""
			width={size}
			height={size}
			loading="lazy"
			class="shrink-0 object-contain {klass}"
			style="width:{size}px;height:{size}px"
			bind:this={img}
		/>
	</picture>
{/if}
