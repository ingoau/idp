<!-- Admin frame: the portal's floating sidebar with an "admin" tag; top bar + bottom tabs on mobile. -->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import { Dialog } from 'bits-ui';
	import {
		LayoutDashboard,
		Users,
		UsersRound,
		AppWindow,
		Ellipsis,
		Search,
		ArrowLeft,
		TriangleAlert,
		ChevronRight,
		X
	} from '@lucide/svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import SudoPill from './SudoPill.svelte';
	import { ui } from './ui.svelte.ts';

	let {
		brand,
		user,
		peopleCount,
		needsCount,
		sudoUntil,
		migration,
		configOk,
		children
	}: {
		brand: string;
		user: { name: string; username: string; avatar: string | null };
		peopleCount: number;
		needsCount: number;
		sudoUntil: number;
		migration: boolean;
		configOk: boolean;
		children: Snippet;
	} = $props();

	let more = $state(false);

	const nav = $derived([
		{ href: '/admin', label: 'Overview', count: 0 },
		{ href: '/admin/people', label: 'People', count: peopleCount },
		{ href: '/admin/groups', label: 'Groups', count: 0 },
		{ href: '/admin/apps', label: 'Apps', count: 0 },
		{ href: '/admin/activity', label: 'Activity', count: 0 },
		{ href: '/admin/config', label: 'Config', count: 0 },
		...(migration ? [{ href: '/admin/migration', label: 'Migration', count: 0 }] : [])
	]);
	const tabs = [
		{ href: '/admin', label: 'Overview', icon: LayoutDashboard },
		{ href: '/admin/people', label: 'People', icon: Users },
		{ href: '/admin/groups', label: 'Groups', icon: UsersRound },
		{ href: '/admin/apps', label: 'Apps', icon: AppWindow }
	];
	const path = $derived(page.url.pathname);
	const active = (href: string) =>
		href === '/admin' ? path === '/admin' : path === href || path.startsWith(href + '/');
	const moreActive = $derived(!tabs.some((t) => active(t.href)));
	// Set after mount so server and client render the same text first.
	let isMac = $state(false);
	onMount(() => (isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)));
	let firstInSheet = $state<HTMLElement | null>(null);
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
		class="sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto px-[44px] pt-14 pb-12 md:flex md:w-[238px] lg:w-[290px] lg:px-[60px]"
	>
		<a href="/admin" class="block leading-tight">
			<span class="text-[0.95rem] font-bold">{brand}</span>
			<span class="idp-script block text-[1.35rem] text-accent">admin</span>
		</a>
		<nav aria-label="Admin" class="mt-10 flex flex-col gap-4 text-[0.95rem]">
			{#each nav as n (n.href)}
				<a
					href={n.href}
					class="flex items-center gap-2 {active(n.href)
						? 'font-semibold text-ink'
						: 'text-muted hover:text-ink'}"
					aria-current={active(n.href) ? 'page' : undefined}
				>
					{#if active(n.href)}<Mark type="highlight">{n.label}</Mark>{:else}{n.label}{/if}
					{#if n.count}<span class="text-xs text-muted">
							{n.count}<span class="sr-only"> people</span>
						</span>{/if}
				</a>
			{/each}
		</nav>
		<div class="mt-auto text-[0.9rem]">
			<div class="mb-4 empty:hidden"><SudoPill until={sudoUntil} /></div>
			<button
				class="flex w-full items-center justify-between text-muted hover:text-ink"
				onclick={() => (ui.palette = true)}
				aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
			>
				Jump to <kbd aria-hidden="true">{isMac ? '⌘' : 'Ctrl '}K</kbd>
			</button>
			<a href="/" class="mt-4 flex items-center gap-1.5 text-ink-2 hover:text-ink">
				<ArrowLeft class="size-3.5" /> Your apps
			</a>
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
	<header
		class="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-line bg-page/95 px-5 py-3.5 backdrop-blur md:hidden"
	>
		<a href="/admin" class="flex min-w-0 items-baseline gap-2">
			<span class="truncate text-lg font-bold">{brand}</span>
			<span class="idp-script text-[1.4rem] text-accent">admin</span>
		</a>
		<div class="flex shrink-0 items-center gap-2.5">
			<button
				class="flex size-10 items-center justify-center rounded-[12px] border border-line bg-card"
				aria-label="Search"
				onclick={() => (ui.palette = true)}
			>
				<Search class="size-[18px]" />
			</button>
			<button
				aria-label="{user.name}: your account and more pages"
				aria-haspopup="dialog"
				onclick={() => (more = true)}
			>
				<Avatar name={user.name} src={user.avatar} size={40} neutral />
			</button>
		</div>
	</header>

	<main
		id="main"
		tabindex="-1"
		class="idp-page min-w-0 flex-1 px-5 pt-6 pb-28 outline-none md:px-0 md:pt-12 md:pr-[44px] md:pb-16 lg:pr-[60px]"
	>
		<div class="max-w-[1100px]">
			{#if !configOk && !path.startsWith('/admin/config')}
				<a
					href="/admin/config"
					class="mb-5 flex items-center gap-3 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
				>
					<TriangleAlert class="size-4 shrink-0" />
					<span class="flex-1">
						<b>A config change wasn’t applied.</b> Still running the last good config.
					</span>
					<ChevronRight class="size-4" />
				</a>
			{/if}
			{@render children()}
		</div>
	</main>

	<!-- Mobile tabs -->
	<nav
		aria-label="Admin"
		class="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 overflow-x-clip border-t border-line bg-page px-2 pt-2 pb-[max(env(safe-area-inset-bottom),0.75rem)] md:hidden"
	>
		{#each tabs as t (t.href)}
			<a
				href={t.href}
				class="relative flex min-h-11 flex-col items-center gap-1 text-xs {active(t.href)
					? 'font-semibold text-ink'
					: 'text-ink-2'}"
				aria-current={active(t.href) ? 'page' : undefined}
			>
				<span class="relative" aria-hidden="true">
					<t.icon class="size-6" strokeWidth={1.6} />
					{#if t.href === '/admin' && needsCount}<span
							class="absolute -top-1.5 -right-3 flex size-5 items-center justify-center rounded-full bg-ink text-[0.65rem] font-bold text-page"
						>
							{needsCount}
						</span>{/if}
				</span>
				{#if active(t.href)}<Mark type="highlight">{t.label}</Mark>{:else}{t.label}{/if}
				{#if t.href === '/admin' && needsCount}<span class="sr-only">
						, {needsCount}
						{needsCount === 1 ? 'thing needs' : 'things need'} you
					</span>{/if}
			</a>
		{/each}
		<button
			class="flex flex-col items-center gap-1 text-xs {moreActive
				? 'font-semibold text-ink'
				: 'text-ink-2'}"
			onclick={() => (more = true)}
			aria-haspopup="dialog"
			aria-current={moreActive ? 'page' : undefined}
		>
			<Ellipsis class="size-6" strokeWidth={1.6} aria-hidden="true" />
			{#if moreActive}<Mark type="highlight">More</Mark>{:else}More{/if}
		</button>
	</nav>
</div>

<Dialog.Root bind:open={more}>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/30" />
		<Dialog.Content
			class="idp-sheet fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-card px-6 pt-3 pb-10 shadow-2xl"
			onOpenAutoFocus={(e) => {
				// Start on Close, not on "Sign out".
				e.preventDefault();
				firstInSheet?.focus();
			}}
		>
			<div class="mx-auto mb-3 h-1.5 w-12 rounded-full bg-line" aria-hidden="true"></div>
			<div class="mb-2 flex justify-end">
				<Dialog.Close
					bind:ref={firstInSheet}
					class="-mr-2 flex size-11 items-center justify-center rounded-full text-muted hover:text-ink"
					aria-label="Close"
				>
					<X class="size-5" />
				</Dialog.Close>
			</div>
			<Dialog.Title class="sr-only">More</Dialog.Title>
			<div class="flex items-center gap-4 border-b border-line pb-5">
				<Avatar name={user.name} src={user.avatar} size={48} neutral />
				<div class="min-w-0 flex-1">
					<div class="text-lg font-bold">{user.name}</div>
					<div class="text-muted">@{user.username} · admin</div>
				</div>
				<SudoPill until={sudoUntil} />
			</div>
			{#each [['/admin/activity', 'Activity'], ['/admin/activity/webhooks', 'Webhook deliveries'], ['/admin/activity/email', 'Emails'], ['/admin/config', 'Config'], ...(migration ? [['/admin/migration', 'Domain migration']] : []), ['/', 'Your apps']] as [href, label] (href)}
				<a
					{href}
					class="flex items-center justify-between border-b border-line py-4 text-lg"
					onclick={() => (more = false)}
				>
					{label}
					<ChevronRight class="size-5 text-muted" aria-hidden="true" />
				</a>
			{/each}
			<form method="POST" action="/signout">
				<button class="w-full py-4 text-left text-lg text-muted">Sign out</button>
			</form>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
