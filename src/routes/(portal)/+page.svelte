<script lang="ts">
	import { onMount } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { tinykeys } from 'tinykeys';
	import { toast } from 'svelte-sonner';
	import { Command, Dialog } from 'bits-ui';
	import { Search, ChevronRight } from '@lucide/svelte';
	import AppTile from '#lib/components/AppTile.svelte';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Doodle from '#lib/components/Doodle.svelte';
	import { partOfDay } from '#lib/greeting.ts';

	let { data } = $props();
	// The server greets in the saved time zone; once mounted, use the browser's clock. Derived,
	// so a rename (live:user-changed) shows up without a reload.
	let part = $state<string | null>(null);
	const greeting = $derived(part ? `${part}, ${data.greeting.first}` : data.greeting.text);
	let mod = $state('Ctrl ');
	const pinnedKeys = $derived(new Set(data.pinned.map((p) => p.key)));
	let q = $state('');
	let palette = $state(false);

	const all = $derived(data.categories.flatMap((c) => c.apps));
	const filtered = $derived(
		q ? all.filter((a) => a.name.toLowerCase().includes(q.toLowerCase())) : null
	);
	const nudgeText = $derived.by(() => {
		const n = data.nudge;
		if (!n) return null;
		const what = n.level === 'strong' ? 'Add a passkey with a PIN' : 'Add a second way to sign in';
		return `${what}${n.app ? ` to open ${n.app}` : ''}`;
	});

	onMount(() => {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		const saved = /(?:^|;\s*)idp_tz=([^;]*)/.exec(document.cookie)?.[1];
		// Keep the cookie in step when you travel or change the system time zone.
		if (!saved || decodeURIComponent(saved) !== tz)
			document.cookie = `idp_tz=${encodeURIComponent(tz)}; path=/; max-age=31536000; samesite=lax`;
		part = partOfDay(new Date().getHours());
		if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) mod = '⌘';
		const keys: Record<string, (e: KeyboardEvent) => void> = {
			'$mod+k': (e) => {
				e.preventDefault();
				palette = true;
			},
			'/': (e) => {
				if ((e.target as HTMLElement)?.closest('input,textarea')) return;
				e.preventDefault();
				palette = true;
			}
		};
		for (let i = 1; i <= 9; i++)
			keys[String(i)] = (e) => {
				if ((e.target as HTMLElement)?.closest('input,textarea,[role=dialog]')) return;
				const app = data.pinned[i - 1];
				if (app && !app.locked) location.assign(app.url);
			};
		return tinykeys(window, keys);
	});

	async function pin(key: string, name: string) {
		const body = new FormData();
		body.set('item', key);
		const res = await fetch('?/pin', {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const r = await res.json().catch(() => null);
		await invalidateAll();
		const pinned = r?.data ? JSON.parse(r.data)?.[1] : undefined;
		toast(pinned === false ? `Unpinned ${name}` : `Pinned ${name}`);
	}
</script>

<svelte:head><title>Apps · {data.brand.name}</title></svelte:head>

<div class="max-w-[1100px]">
	<div class="flex items-start justify-between gap-6">
		<h1
			class="text-[2.6rem] md:text-[2.9rem] {data.greeting.script
				? 'idp-script'
				: 'font-semibold tracking-tight'}"
		>
			{greeting}
		</h1>
		<button
			class="mt-2 hidden h-10 w-[238px] items-center justify-between rounded-[12px] border border-line bg-card px-4 text-sm text-muted hover:border-faint md:flex"
			onclick={() => (palette = true)}
			aria-keyshortcuts={mod === '⌘' ? 'Meta+K' : 'Control+K'}
		>
			Search <kbd aria-hidden="true">{mod}K</kbd>
		</button>
	</div>

	{#if all.length || data.pinned.length}
		<label class="relative mt-5 block md:hidden">
			<span class="sr-only">Search apps</span>
			<Search
				class="absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted"
				aria-hidden="true"
			/>
			<input
				class="idp-input !rounded-2xl !py-3.5 !pl-11"
				placeholder="Search apps"
				bind:value={q}
				type="search"
			/>
		</label>
	{/if}

	{#if nudgeText && data.nudge}
		<a
			href="/security"
			class="mt-5 flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 text-sm md:inline-flex md:rounded-xl md:py-2.5"
		>
			<span class="size-2 shrink-0 rounded-full bg-todo"></span>
			<span class="flex-1"
				>{nudgeText}{#if !data.nudge.mandatory}<span class="md:hidden"> ·</span>
					<Mark type="underline"
						><span class="font-semibold"
							>{data.nudge.daysLeft} {data.nudge.daysLeft === 1 ? 'day' : 'days'} left</span
						></Mark
					>{/if}</span
			>
			<ChevronRight class="size-4 text-faint md:hidden" />
		</a>
	{/if}

	{#if data.handoff}
		<a
			href="/migrate/start"
			class="mt-3 flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 text-sm md:inline-flex md:rounded-xl md:py-2.5"
		>
			<span class="size-2 shrink-0 rounded-full bg-todo"></span>
			<span class="flex-1"
				>We’re moving to <code>{new URL(data.handoff.newUrl).host}</code>. <Mark type="underline"
					><span class="font-semibold">Set up your passkey there</span></Mark
				></span
			>
			<ChevronRight class="size-4 text-faint" />
		</a>
	{/if}

	{#if filtered}
		<section class="mt-7">
			<h2 class="mb-3 text-sm font-semibold text-muted">Results</h2>
			{#if filtered.length}
				<div class="grid grid-cols-[repeat(auto-fill,minmax(130px,144px))] gap-3">
					{#each filtered as app (app.key)}<AppTile {app} />{/each}
				</div>
			{:else}
				<p class="text-sm text-muted">No apps match “{q}”.</p>
			{/if}
		</section>
	{:else if !all.length}
		<section
			class="mt-8 flex min-h-[60vh] flex-col items-center justify-center rounded-[20px] border border-dashed border-line px-6 py-16 text-center"
		>
			<Doodle kind="box" size={110} />
			<h2 class="mt-6 text-xl font-bold">No apps yet</h2>
			<p class="mt-2 max-w-sm text-sm leading-relaxed text-ink-2">
				Apps show up here once an admin gives you access. There’s nothing you need to do for now.
			</p>
			{#if data.canRequest}<a
					href="/groups"
					class="mt-5 text-sm font-semibold underline-offset-4 hover:underline"
					>Browse groups you can ask to join</a
				>{/if}
		</section>
	{:else}
		{#if data.pinned.length}
			<section class="mt-8">
				<h2 class="mb-3 text-sm font-semibold text-muted">Pinned</h2>
				<div class="grid grid-cols-4 gap-3 md:grid-cols-[repeat(auto-fill,minmax(130px,144px))]">
					{#each data.pinned as app, i (app.key)}
						<AppTile
							{app}
							number={i < 9 ? i + 1 : undefined}
							pinned
							onpin={() => pin(app.key, app.name)}
						/>
					{/each}
				</div>
			</section>
		{/if}
		{#each data.categories as cat (cat.name)}
			<section class="mt-8">
				<h2 class="mb-3 text-sm font-semibold text-muted">{cat.name}</h2>
				<div class="grid grid-cols-4 gap-3 md:grid-cols-[repeat(auto-fill,minmax(130px,144px))]">
					{#each cat.apps as app (app.key)}<AppTile
							{app}
							pinned={pinnedKeys.has(app.key)}
							onpin={() => pin(app.key, app.name)}
						/>{/each}
				</div>
			</section>
		{/each}
		<p class="mt-10 text-center text-sm text-muted md:hidden">Long-press an app to pin it</p>
		<p class="mt-10 hidden text-sm text-muted md:block">
			Right-click an app (or press Shift+F10) to pin it. Keys 1–9 open your pinned apps.
		</p>
	{/if}
</div>

<Dialog.Root bind:open={palette}>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="fixed top-[14vh] left-1/2 z-50 w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[18px] border border-line bg-card shadow-2xl"
		>
			<Dialog.Title class="sr-only">Search apps and actions</Dialog.Title>
			<Command.Root>
				<div class="flex items-center gap-3 border-b border-line px-4">
					<Search class="size-4 text-muted" aria-hidden="true" />
					<Command.Input
						class="h-14 flex-1 bg-transparent text-base outline-none"
						placeholder="Search apps and actions"
						aria-label="Search apps and actions"
					/>
					<kbd aria-hidden="true">esc</kbd>
				</div>
				<Command.List class="max-h-[360px] overflow-y-auto p-2">
					<!-- The viewport gives the input its aria-controls target. -->
					<Command.Viewport>
						<Command.Empty class="p-4 text-sm text-muted">Nothing matches.</Command.Empty>
						<Command.Group>
							<Command.GroupHeading class="px-2 pt-2 pb-1 text-xs text-muted"
								>Apps</Command.GroupHeading
							>
							<Command.GroupItems>
								{#each all as app (app.key)}
									<Command.Item
										value={app.name}
										onSelect={() => location.assign(app.locked ? '/security' : app.url)}
										class="flex cursor-pointer items-center gap-3 rounded-[10px] px-2 py-2 data-selected:bg-field"
									>
										<AppIcon icon={app.icon} url={app.iconUrl} name={app.name} size={22} />
										<span class="text-sm font-medium">{app.name}</span>
										<span class="text-xs text-muted">{app.category}</span>
									</Command.Item>
								{/each}
							</Command.GroupItems>
						</Command.Group>
						<Command.Group>
							<Command.GroupHeading class="px-2 pt-3 pb-1 text-xs text-muted"
								>Actions</Command.GroupHeading
							>
							<Command.GroupItems>
								{#each [['Add a passkey', '/security?add=passkey'], ['Your groups', '/groups'], ['Edit your profile', '/profile'], ['Signed-in devices', '/security#devices'], ...(data.isAdmin ? [['Open admin', '/admin']] : [])] as [label, href] (href)}
									<Command.Item
										value={label}
										onSelect={() => goto(href)}
										class="flex cursor-pointer items-center gap-3 rounded-[10px] px-2 py-2 text-sm data-selected:bg-field"
									>
										<span
											class="flex size-[22px] items-center justify-center rounded-md bg-field text-muted"
											>→</span
										>{label}
									</Command.Item>
								{/each}
							</Command.GroupItems>
						</Command.Group>
					</Command.Viewport>
				</Command.List>
			</Command.Root>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
