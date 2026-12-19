<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Dialog, ToggleGroup } from 'bits-ui';
	import { Search, ChevronRight } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import LevelBadge from '#lib/components/LevelBadge.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import { ui, ago } from '#lib/components/admin/ui.svelte.ts';
	import { listKeys } from '#lib/components/admin/keys.ts';

	let { data } = $props();
	type Person = (typeof data.people)[number];
	type Filter = 'all' | 'setup' | 'invited' | 'admins' | 'disabled';

	let q = $state(page.url.searchParams.get('q') ?? '');
	let filter = $state<Filter>((page.url.searchParams.get('filter') as Filter) ?? 'all');
	let focus = $state(-1);
	let importOpen = $state(false);
	let search: HTMLInputElement;

	const tests: Record<Filter, (p: Person) => boolean> = {
		all: () => true,
		setup: (p) => p.needsSetup,
		invited: (p) => p.invited,
		admins: (p) => p.admin,
		disabled: (p) => p.disabled
	};
	const chips: [Filter, string][] = [
		['all', 'All'],
		['setup', 'Needs setup'],
		['invited', 'Invited'],
		['admins', 'Admins'],
		['disabled', 'Disabled']
	];
	const counts = $derived(
		Object.fromEntries(chips.map(([f]) => [f, data.people.filter(tests[f]).length])) as Record<
			Filter,
			number
		>
	);
	// Empty filters (other than All) aren't shown.
	const shown = $derived(chips.filter(([f]) => f === 'all' || counts[f]));
	const rows = $derived.by(() => {
		const t = q.trim().toLowerCase();
		return data.people
			.filter(tests[filter])
			.filter(
				(p) =>
					!t ||
					p.name.toLowerCase().includes(t) ||
					p.username.includes(t) ||
					(p.email ?? '').includes(t) ||
					p.groups.some((g) => g.includes(t))
			);
	});
	$effect(() => {
		void rows;
		if (focus >= rows.length) focus = rows.length - 1;
	});

	const need = (p: Person) => (p.required === 'strong' ? 'Needs passkey' : 'Needs a second step');
	onMount(() =>
		listKeys({
			count: () => rows.length,
			index: () => focus,
			set: (i) => (focus = i),
			open: (i) => goto(`/admin/people/${rows[i].id}`),
			search: () => search?.focus()
		})
	);
</script>

<svelte:head><title>People · Admin</title></svelte:head>

<div class="flex items-center justify-between gap-4">
	<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">People</h1>
	<div class="flex gap-2">
		<Button class="max-md:hidden" onclick={() => (importOpen = true)}>Import</Button>
		<Button variant="primary" onclick={() => (ui.invite = true)}>Invite someone</Button>
	</div>
</div>

<div class="mt-5 flex flex-col gap-3 md:flex-row md:items-center">
	<label class="relative block md:w-[280px]">
		<Search class="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint md:hidden" />
		<input
			bind:this={search}
			bind:value={q}
			onkeydown={(e) => {
				if (e.key === 'Escape') search.blur();
				if (e.key === 'Enter' && rows.length) goto(`/admin/people/${rows[Math.max(0, focus)].id}`);
			}}
			type="search"
			class="idp-input !py-2 max-md:!pl-10 md:!pr-10"
			placeholder="Search name, username or email"
		/>
		<span class="absolute top-1/2 right-3 -translate-y-1/2 max-md:hidden"><kbd>/</kbd></span>
	</label>
	<!-- Always one filter on: clicking the current chip leaves it on. Chips come and go with live
	     counts; rebuild the group when they do, or its single Tab stop can point at a chip that's gone. -->
	{#key shown.map(([f]) => f).join()}
		<ToggleGroup.Root
			type="single"
			bind:value={
				() => filter,
				(v) => {
					if (v) filter = v as Filter;
					focus = -1;
				}
			}
			aria-label="Filter people"
			class="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 md:mx-0 md:px-0 md:pb-0"
		>
			{#each shown as [f, label] (f)}
				<ToggleGroup.Item
					value={f}
					class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[0.8rem] font-medium text-ink-2 hover:border-faint data-[state=on]:border-ink data-[state=on]:bg-ink data-[state=on]:text-page"
				>
					{label} <span class="opacity-70">{counts[f]}</span>
				</ToggleGroup.Item>
			{/each}
		</ToggleGroup.Root>
	{/key}
</div>

<!-- Desktop table -->
<div class="idp-card mt-5 hidden overflow-hidden md:block">
	<table class="w-full text-sm">
		<thead>
			<tr class="border-b border-line text-left text-xs text-muted">
				<th class="py-2.5 pl-5 font-medium">Person</th>
				<th class="font-medium">Groups</th>
				<th class="font-medium">Sign-in</th>
				<th class="font-medium">Last seen</th>
				<th class="pr-5"></th>
			</tr>
		</thead>
		<tbody>
			{#each rows as p, i (p.id)}
				<tr
					data-row={i}
					class="cursor-pointer border-b border-line-soft last:border-0 hover:bg-field/40 {focus ===
					i
						? 'bg-field/60 shadow-[inset_3px_0_0_var(--idp-ink)]'
						: ''}"
					onclick={() => goto(`/admin/people/${p.id}`)}
				>
					<td class="py-3 pl-5">
						<a
							href="/admin/people/{p.id}"
							class="flex items-center gap-3"
							onclick={(e) => e.stopPropagation()}
						>
							<Avatar name={p.name} src={p.avatar} seed={p.username} size={32} />
							<span class="leading-tight">
								<span class="block font-semibold {p.disabled ? 'text-muted' : ''}">{p.name}</span>
								<span class="block text-xs text-muted">@{p.username}</span>
							</span>
						</a>
					</td>
					<td class="max-w-[220px] truncate pr-4 text-ink-2">{p.groups.join(', ') || '—'}</td>
					<td class="pr-4">
						{#if p.capable}
							<span class="flex items-center gap-2">
								<LevelBadge level={p.capable} /><span class="text-xs text-muted">{p.methods}</span>
							</span>
						{:else}
							<span class="text-xs text-muted">{p.methods}</span>
						{/if}
					</td>
					<td class="pr-4 text-ink-2">{ago(p.lastSeen)}</td>
					<td class="pr-5 text-right">
						{#if p.disabled}<Pill>Disabled</Pill>
						{:else if p.invited}<Pill>
								{p.linkSent ? 'Invited · link sent' : 'Invited · link expired'}
							</Pill>
						{:else if p.needsSetup}<span class="text-xs font-medium whitespace-nowrap">
								<Mark type="underline">{need(p)}</Mark>
							</span>
						{:else if p.admin}<span class="text-xs text-muted">admin</span>{/if}
					</td>
				</tr>
			{:else}
				<tr>
					<td colspan="5" class="px-5 py-8 text-center text-muted">
						{q ? `Nobody matches “${q}”.` : 'Nobody here.'}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
<p class="mt-3 hidden items-center gap-1.5 text-xs text-faint md:flex">
	<kbd>j</kbd><kbd>k</kbd> move · <kbd>Enter</kbd> open · <kbd>n</kbd> invite · <kbd>g</kbd><kbd>
		g
	</kbd> groups
</p>

<!-- Mobile list -->
<div class="idp-card idp-list mt-4 md:hidden">
	{#each rows as p (p.id)}
		<a href="/admin/people/{p.id}" class="flex items-center gap-3 px-4 py-3.5">
			<Avatar name={p.name} src={p.avatar} seed={p.username} size={40} />
			<div class="min-w-0 flex-1">
				<div class="truncate font-semibold {p.disabled ? 'text-muted' : ''}">
					{p.name}
				</div>
				<div class="truncate text-xs text-muted">
					{#if p.disabled}<Pill>
							Disabled
						</Pill>{:else if p.invited}Invited{:else if p.needsSetup}<Mark type="underline">
							{need(p)}
						</Mark>{:else}{p.groups.join(', ') || '@' + p.username}{/if}
				</div>
			</div>
			{#if p.capable && !p.disabled}<LevelBadge level={p.capable} />{/if}
			<ChevronRight class="size-4 text-faint" />
		</a>
	{:else}
		<div class="px-4 py-8 text-center text-sm text-muted">
			{q ? `Nobody matches “${q}”.` : 'Nobody here.'}
		</div>
	{/each}
</div>

<Dialog.Root bind:open={importOpen}>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-1/2 left-1/2 z-50 w-[min(520px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			<Dialog.Title class="idp-script text-[2rem]">Bring people over</Dialog.Title>
			<Dialog.Description class="mt-1 text-sm leading-relaxed text-ink-2">
				Imports run from the command line inside the container. They bring over usernames, names,
				emails and group memberships. Passwords and passkeys can’t move, so everyone gets a setup
				link instead (shown here per person, as a CSV, or emailed).
			</Dialog.Description>
			<div class="mt-5 space-y-2.5">
				<CopyField boxed={false} size="sm" value="idp import authelia /config/users_database.yml" />
				<CopyField boxed={false} size="sm" value="idp import lldap --url http://lldap:17170" />
				<CopyField
					boxed={false}
					size="sm"
					value="idp import authentik --url https://authentik.example --token …"
				/>
			</div>
			<p class="mt-4 text-xs text-muted">
				Add <code>--dry-run</code> to see what would change. Groups that don’t exist yet are written
				to <code>config.d/imported-groups.yaml</code> (or printed, if config is read-only).
			</p>
			<div class="mt-5 flex justify-end">
				<Button variant="primary" onclick={() => (importOpen = false)}>Got it</Button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
