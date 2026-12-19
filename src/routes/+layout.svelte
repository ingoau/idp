<script lang="ts">
	import './layout.css';
	import { onMount } from 'svelte';
	import { onNavigate } from '$app/navigation';
	import { Toaster } from 'svelte-sonner';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Cross-fade between pages (styles in layout.css). Only when the path changes: filters and
	// searches that just rewrite the query string should update in place, not blink.
	onNavigate((nav) => {
		if (!document.startViewTransition) return;
		if (!nav.from || !nav.to || nav.from.url.pathname === nav.to.url.pathname) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		// A drawer, dialog or menu that's still closing (you picked a link in it) would be caught
		// in the snapshot under the new page; let it finish closing over the new page instead.
		if (
			document.querySelector(
				'[data-vaul-drawer], [role="dialog"], [role="alertdialog"], [role="menu"]'
			)
		)
			return;
		// From here on view transitions animate page changes; stop the first-load animation.
		document.documentElement.dataset.vt = '';
		return new Promise((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await nav.complete.catch(() => {});
			});
		});
	});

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
