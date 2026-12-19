<!-- Portal frame: floating text sidebar on desktop; top bar, bottom tabs and a sheet on mobile. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { Dialog } from 'bits-ui';
	import { LayoutGrid, Users, User, Shield, ChevronRight, X } from '@lucide/svelte';
	import Mark from './Mark.svelte';
	import Avatar from './Avatar.svelte';
	import { connectLive } from '#lib/live.svelte.ts';
	import SudoDialog from './admin/SudoDialog.svelte';

	let {
		brand,
		user,
		isAdmin,
		requestCount = 0,
		securityDot = false,
		children
	}: {
		brand: string;
		user: { name: string; username: string; avatar: string | null };
		isAdmin: boolean;
		requestCount?: number;
		securityDot?: boolean;
		children: Snippet;
	} = $props();

	let sheet = $state(false);
	onMount(() => connectLive());

	const nav = $derived([
		{ href: '/', label: 'Apps', icon: LayoutGrid, badge: 0, dot: false },
		{ href: '/groups', label: 'Groups', icon: Users, badge: requestCount, dot: false },
		{ href: '/profile', label: 'Profile', icon: User, badge: 0, dot: false },
		{ href: '/security', label: 'Security', icon: Shield, badge: 0, dot: securityDot }
	]);
	/** Screen-reader text for the count and dot next to a tab. */
	const extra = (n: { badge: number; dot: boolean }) =>
		n.badge
			? `, ${n.badge} ${n.badge === 1 ? 'request' : 'requests'} to review`
			: n.dot
				? ', needs attention'
				: '';
	let firstInSheet = $state<HTMLElement | null>(null);
	const active = (href: string) =>
		href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(href);
</script>

<a
	href="#main"
	class="sr-only z-[80] rounded-lg bg-card px-3 py-2 text-sm font-semibold shadow focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
>
	Skip to content
</a>

<div class="min-h-dvh md:flex">
	<!-- Desktop sidebar -->
	<aside
		class="sticky top-0 hidden h-dvh w-[290px] shrink-0 flex-col overflow-y-auto px-[60px] pt-14 pb-14 md:flex"
	>
		<a href="/" class="text-[0.95rem] font-bold">{brand}</a>
		<nav aria-label="Main" class="mt-12 flex flex-col gap-4 text-[0.95rem]">
			{#each nav as n (n.href)}
				<a
					href={n.href}
					class="flex items-center gap-2 {active(n.href)
						? 'font-semibold text-ink'
						: 'text-muted hover:text-ink'}"
					aria-current={active(n.href) ? 'page' : undefined}
				>
					{#if active(n.href)}<Mark type="highlight">{n.label}</Mark>{:else}{n.label}{/if}
					{#if n.badge}<span class="text-xs font-bold text-ink" aria-hidden="true">
							{n.badge}
						</span>{/if}
					{#if n.dot}<span class="size-1.5 rounded-full bg-todo" aria-hidden="true"></span>{/if}
					{#if extra(n)}<span class="sr-only">{extra(n)}</span>{/if}
				</a>
			{/each}
		</nav>
		<div class="mt-auto">
			{#if isAdmin}
				<a href="/admin" class="flex items-center gap-1 text-[0.95rem] text-ink-2 hover:text-ink">
					Admin <ChevronRight class="size-3.5" aria-hidden="true" />
				</a>
			{/if}
			<div class="mt-4 border-t border-line pt-5">
				<div class="flex items-center gap-3">
					<Avatar name={user.name} src={user.avatar} size={32} neutral />
					<div class="min-w-0 leading-tight">
						<div class="truncate text-sm font-semibold">{user.name}</div>
						<div class="truncate text-xs text-muted">@{user.username}</div>
					</div>
				</div>
				<form method="POST" action="/signout" class="mt-4">
					<button class="-my-1 py-1 text-sm text-muted hover:text-ink">Sign out</button>
				</form>
			</div>
		</div>
	</aside>

	<!-- Mobile top bar -->
	<header class="flex items-center justify-between border-b border-line px-5 py-4 md:hidden">
		<a href="/" class="text-lg font-bold">{brand}</a>
		<button
			onclick={() => (sheet = true)}
			aria-label="{user.name}: your account"
			aria-haspopup="dialog"
		>
			<Avatar name={user.name} src={user.avatar} size={40} neutral />
		</button>
	</header>

	<main
		id="main"
		tabindex="-1"
		class="idp-page min-w-0 flex-1 px-5 pt-6 pb-28 outline-none md:px-0 md:pt-14 md:pr-[60px] md:pb-16"
	>
		{@render children()}
	</main>

	<!-- Mobile tabs -->
	<nav
		aria-label="Main"
		class="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t border-line bg-page/95 pt-2 pb-[max(env(safe-area-inset-bottom),0.75rem)] backdrop-blur md:hidden"
	>
		{#each nav as n (n.href)}
			<a
				href={n.href}
				class="relative flex min-h-11 flex-col items-center gap-1 text-xs {active(n.href)
					? 'font-semibold text-ink'
					: 'text-muted'}"
				aria-current={active(n.href) ? 'page' : undefined}
			>
				<span class="relative" aria-hidden="true">
					<n.icon class="size-6" strokeWidth={1.6} />
					{#if n.badge}<span
							class="absolute -top-1.5 -right-3 flex size-5 items-center justify-center rounded-full bg-ink text-[0.65rem] font-bold text-page"
						>
							{n.badge}
						</span>{/if}
					{#if n.dot}<span class="absolute -top-1 -right-2 size-3 rounded-full bg-todo"></span>{/if}
				</span>
				{#if active(n.href)}<Mark type="highlight">{n.label}</Mark>{:else}{n.label}{/if}
				{#if extra(n)}<span class="sr-only">{extra(n)}</span>{/if}
			</a>
		{/each}
	</nav>
</div>

<SudoDialog first={user.name.split(' ')[0]} minutes={15} />

<Dialog.Root bind:open={sheet}>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="idp-sheet fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-card px-6 pt-3 pb-10 shadow-2xl"
			onOpenAutoFocus={(e) => {
				// Start on something harmless, not "Sign out" (Enter would sign you out).
				e.preventDefault();
				firstInSheet?.focus();
			}}
		>
			<div class="mx-auto mb-3 h-1.5 w-12 rounded-full bg-line" aria-hidden="true"></div>
			<div class="mb-3 flex justify-end">
				<Dialog.Close
					bind:ref={firstInSheet}
					class="-mr-2 flex size-11 items-center justify-center rounded-full text-muted hover:text-ink"
					aria-label="Close"
				>
					<X class="size-5" />
				</Dialog.Close>
			</div>
			<Dialog.Title class="sr-only">Your account</Dialog.Title>
			<div class="flex items-center gap-4 border-b border-line pb-5">
				<Avatar name={user.name} src={user.avatar} size={56} neutral />
				<div>
					<div class="text-lg font-bold">{user.name}</div>
					<div class="text-muted">@{user.username}{isAdmin ? ' · admin' : ''}</div>
				</div>
			</div>
			{#if isAdmin}
				<a
					href="/admin"
					class="flex items-center justify-between border-b border-line py-4 text-lg"
					onclick={() => (sheet = false)}
				>
					Admin <ChevronRight class="size-5 text-muted" aria-hidden="true" />
				</a>
			{/if}
			<form method="POST" action="/signout">
				<button class="w-full py-4 text-left text-lg text-muted">Sign out</button>
			</form>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
