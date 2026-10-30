<script lang="ts">
	import './layout.css';
	import { onMount } from 'svelte';
	import { Toaster } from 'svelte-sonner';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Tell the server our time zone, so it renders "today" and clock times the way we see them.
	// Kept in step when you travel or change the system time zone.
	onMount(() => {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const saved = /(?:^|;\s*)idp_tz=([^;]*)/.exec(document.cookie)?.[1];
		if (!saved || decodeURIComponent(saved) !== tz)
			document.cookie = `idp_tz=${encodeURIComponent(tz)}; path=/; max-age=31536000; samesite=lax`;
	});
</script>

<svelte:head>
	<link rel="icon" href="/favicon.svg" />
	<meta name="theme-color" content="#fafafa" media="(prefers-color-scheme: light)" />
	<meta name="theme-color" content="#111113" media="(prefers-color-scheme: dark)" />
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- brand CSS is generated server-side from validated colours -->
	{@html `<style>${data.brand.css}</style>`}
	{#if data.brand.customCss}<link rel="stylesheet" href="/branding.css" />{/if}
</svelte:head>

{@render children()}

<!-- Above the portal's mobile tab bar (≈4.5rem + safe area) and clear of bottom sheets. -->
<Toaster
	position="bottom-center"
	theme="system"
	mobileOffset={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom))' }}
	toastOptions={{ class: '!font-sans !rounded-xl' }}
/>
