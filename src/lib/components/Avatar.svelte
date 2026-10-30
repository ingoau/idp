<script lang="ts">
	let {
		name,
		src = null,
		size = 36,
		seed,
		neutral = false,
		class: klass = ''
	}: {
		name: string;
		src?: string | null;
		size?: number;
		seed?: string;
		neutral?: boolean;
		class?: string;
	} = $props();

	// Pastel background + deep text, picked from the name so a person keeps their colour.
	const PALETTE = [
		['#dcfce7', '#166534'],
		['#fce7f3', '#9d174d'],
		['#dbeafe', '#1e40af'],
		['#fef3c7', '#92400e'],
		['#ede9fe', '#5b21b6'],
		['#e0f2fe', '#075985'],
		['#ffe4e6', '#9f1239'],
		['#ecfccb', '#3f6212']
	];
	function hash(s: string) {
		let h = 0;
		for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
		return h;
	}
	const initials = $derived.by(() => {
		const parts = name.trim().split(/\s+/).filter(Boolean);
		if (!parts.length) return '?';
		if (parts.length === 1) return parts[0].slice(0, size > 30 ? 2 : 1).toUpperCase();
		return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
	});
	const colors = $derived(
		neutral
			? ['var(--idp-field)', 'var(--idp-ink-2)']
			: PALETTE[hash(seed ?? name) % PALETTE.length]
	);
</script>

{#if src}
	<img
		{src}
		alt=""
		class="shrink-0 rounded-full object-cover {klass}"
		style="width:{size}px;height:{size}px"
	/>
{:else}
	<!-- Initials as generated content: decorative, so they don't clash with a button's own name. -->
	<span
		aria-hidden="true"
		class="idp-initials inline-flex shrink-0 items-center justify-center rounded-full font-bold tracking-wide {klass}"
		style="width:{size}px;height:{size}px;background:{colors[0]};color:{colors[1]};font-size:{Math.max(
			10,
			size * 0.34
		)}px"
		data-initials={initials}
	></span>
{/if}
