<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { DropdownMenu } from 'bits-ui';
	import { ChevronDown, Search, Check, Webhook, Mail } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import { act, clock } from '#lib/components/admin/ui.svelte.ts';
	import { listKeys } from '#lib/components/admin/keys.ts';

	let { data } = $props();

	let q = $state(untrack(() => data.filters.q));
	let input: HTMLInputElement | undefined = $state();
	let expanded = $state<number[]>([]);
	let focus = $state(-1);
	let timer: ReturnType<typeof setTimeout> | undefined;

	const refQuery = $derived(
		/^[0-9a-f]{4}-?[0-9a-f]{4}$/i.test(data.filters.q)
			? data.filters.q.toUpperCase().replace(/^(.{4})-?(.{4})$/, '$1-$2')
			: null
	);

	// Auto-expand ?open=<id> and entries matching a reference code.
	$effect(() => {
		const open = Number(page.url.searchParams.get('open'));
		const auto = data.lines
			.filter((l) => l.id === open || (refQuery && l.ref === refQuery))
			.map((l) => l.id);
		if (auto.length) untrack(() => (expanded = [...new Set([...expanded, ...auto])]));
	});

	function href(patch: Record<string, string | number | null>) {
		const p = new URLSearchParams(page.url.search);
		p.delete('open');
		p.delete('focus');
		for (const [k, v] of Object.entries(patch)) {
			if (v === null || v === '') p.delete(k);
			else p.set(k, String(v));
		}
		const s = p.toString();
		return s ? `?${s}` : page.url.pathname;
	}
	function apply(patch: Record<string, string | number | null>) {
		void goto(href(patch), { replace: true, reset: false });
	}
	function onSearch() {
		clearTimeout(timer);
		timer = setTimeout(() => apply({ q: q.trim(), limit: null }), 300);
	}
	function toggle(id: number) {
		expanded = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id];
	}

	const exportHref = $derived.by(() => {
		const p = new URLSearchParams();
		for (const k of ['q', 'person', 'app', 'period'] as const)
			if (data.filters[k]) p.set(k, data.filters[k]);
		return `/admin/activity/export.csv${p.size ? `?${p}` : ''}`;
	});
	const personLabel = $derived(
		data.people.find((p) => p.id === data.filters.person)?.name ?? 'Anyone'
	);
	const appLabel = $derived(
		data.apps.find((a) => a.key === data.filters.app)?.name ?? (data.filters.app || 'Any app')
	);
	const periodLabel = $derived(
		data.periods.find((p) => p.value === data.filters.period)?.label ?? 'Last 7 days'
	);
	const personName = (id: string | null) => data.people.find((p) => p.id === id);
	const viaText: Record<string, string> = {
		'admin-ui': 'Admin UI',
		portal: 'Portal',
		cli: 'CLI',
		system: 'System',
		'sign-in': 'Sign-in',
		api: 'API',
		ldap: 'LDAP',
		'forward-auth': 'Forward auth'
	};

	onMount(() => {
		if (page.url.searchParams.get('focus')) input?.focus();
		return listKeys({
			count: () => data.lines.length,
			index: () => focus,
			set: (i) => (focus = i),
			open: (i) => toggle(data.lines[i].id),
			search: () => input?.focus()
		});
	});

	const chip =
		'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[12px] border border-line bg-card px-3.5 text-sm hover:border-faint data-[state=open]:border-faint';
	const menu =
		'z-50 max-h-[320px] min-w-[200px] overflow-y-auto rounded-[14px] border border-line bg-card p-1.5 shadow-xl';
	const mitem =
		'flex cursor-pointer items-center justify-between gap-3 rounded-[9px] px-2.5 py-2 text-sm data-highlighted:bg-field';
</script>

<svelte:head><title>Activity · Admin</title></svelte:head>

<div class="flex items-start justify-between gap-4">
	<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Activity</h1>
	<div class="mt-1 flex shrink-0 items-center gap-2">
		<Button href="/admin/activity/webhooks" variant="ghost" class="max-md:hidden">
			{#snippet icon()}<Webhook class="size-4" />{/snippet}Webhook deliveries
		</Button>
		<Button href="/admin/activity/email" variant="ghost" class="max-md:hidden">
			{#snippet icon()}<Mail class="size-4" />{/snippet}Emails
		</Button>
		<Button href={exportHref} download>Export CSV</Button>
	</div>
</div>

<div class="mt-5 flex flex-col gap-3 md:flex-row md:items-center">
	<label class="relative block md:w-[300px]">
		<Search
			class="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint"
		/>
		<input
			bind:this={input}
			bind:value={q}
			oninput={onSearch}
			onkeydown={(e) => {
				if (e.key === 'Enter') {
					clearTimeout(timer);
					apply({ q: q.trim(), limit: null });
				} else if (e.key === 'Escape') input?.blur();
			}}
			type="search"
			class="idp-input !h-10 !py-0 !pr-10 !pl-10"
			placeholder="Search or paste a reference code"
			aria-label="Search activity"
		/>
		<span class="absolute top-1/2 right-3 -translate-y-1/2 max-md:hidden"><kbd>/</kbd></span>
	</label>
	<div
		class="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 md:mx-0 md:overflow-visible md:px-0 md:pb-0"
	>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger class={chip}
				>{personLabel} <ChevronDown class="size-3.5 text-muted" /></DropdownMenu.Trigger
			>
			<DropdownMenu.Portal>
				<DropdownMenu.Content class={menu} sideOffset={6} align="start">
					<DropdownMenu.Item class={mitem} onSelect={() => apply({ person: null, limit: null })}
						>Anyone {#if !data.filters.person}<Check class="size-4" />{/if}</DropdownMenu.Item
					>
					{#each data.people as p (p.id)}
						<DropdownMenu.Item class={mitem} onSelect={() => apply({ person: p.id, limit: null })}>
							<span>{p.name} <span class="text-xs text-muted">@{p.username}</span></span>
							{#if data.filters.person === p.id}<Check class="size-4" />{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger class={chip}
				>{appLabel} <ChevronDown class="size-3.5 text-muted" /></DropdownMenu.Trigger
			>
			<DropdownMenu.Portal>
				<DropdownMenu.Content class={menu} sideOffset={6} align="start">
					<DropdownMenu.Item class={mitem} onSelect={() => apply({ app: null, limit: null })}
						>Any app {#if !data.filters.app}<Check class="size-4" />{/if}</DropdownMenu.Item
					>
					{#each data.apps as a (a.key)}
						<DropdownMenu.Item class={mitem} onSelect={() => apply({ app: a.key, limit: null })}
							>{a.name}
							{#if data.filters.app === a.key}<Check class="size-4" />{/if}</DropdownMenu.Item
						>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger class={chip}
				>{periodLabel} <ChevronDown class="size-3.5 text-muted" /></DropdownMenu.Trigger
			>
			<DropdownMenu.Portal>
				<DropdownMenu.Content class={menu} sideOffset={6} align="start">
					{#each data.periods as p (p.value)}
						<DropdownMenu.Item
							class={mitem}
							onSelect={() => apply({ period: p.value === '7d' ? null : p.value, limit: null })}
						>
							{p.label}
							{#if data.filters.period === p.value}<Check class="size-4" />{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	</div>
</div>

<p class="mt-3 text-sm text-muted">
	Paste a reference code from an error page to jump to it. Kept for {data.retention}.
</p>

<div class="idp-card idp-list mt-4 overflow-hidden">
	{#each data.lines as l, i (l.id)}
		{@const open = expanded.includes(l.id)}
		<div data-row={i} class={focus === i ? 'bg-field/50' : ''}>
			<button
				type="button"
				class="flex w-full items-start gap-4 px-4 py-3.5 text-left hover:bg-field/40 md:px-5"
				aria-expanded={open}
				onclick={() => {
					focus = i;
					toggle(l.id);
				}}
			>
				<span class="w-14 shrink-0 pt-0.5 text-xs text-muted md:w-16">{clock(l.at)}</span>
				<span class="min-w-0 flex-1">
					<span class="block text-sm font-semibold break-words">{l.title}</span>
					{#if l.ref && l.ref === refQuery}
						<span class="mt-1 block text-xs text-muted"
							>ref <span class="ml-2 inline-block"
								><Mark type="circle" padding={[2, 6]}><span class="font-mono">{l.ref}</span></Mark
								></span
							></span
						>
					{:else if l.sub}
						<span class="block truncate text-xs text-muted">{l.sub}</span>
					{/if}
				</span>
				<ChevronDown
					class="mt-0.5 size-4 shrink-0 text-faint transition-transform {open ? 'rotate-180' : ''}"
				/>
			</button>
			{#if open}
				<div class="px-4 pb-4 md:pr-5 md:pl-[100px]">
					<dl
						class="grid grid-cols-1 gap-x-4 gap-y-0.5 rounded-[12px] bg-field/60 px-4 py-3.5 text-sm md:grid-cols-[110px_1fr] md:gap-y-2 [&>dt]:text-xs md:[&>dt]:text-sm max-md:[&>dt:not(:first-child)]:mt-2"
					>
						{#if l.fix}
							{@const p = personName(l.targetId)}
							<dt class="text-muted">App</dt>
							<dd>
								<a class="hover:underline" href="/admin/apps/{encodeURIComponent(l.client ?? '')}"
									>{l.fix.appName}</a
								>
							</dd>
							<dt class="text-muted">Asked for</dt>
							<dd class="font-mono text-[0.8rem] break-all">{l.details.uri}</dd>
							<dt class="text-muted">Allowed</dt>
							<dd class="font-mono text-[0.8rem] break-all">
								{((l.details.allowed as string[]) ?? []).join(', ') || '—'}
							</dd>
							<dt class="text-muted">Person</dt>
							<dd>
								{#if p}<a class="hover:underline" href="/admin/people/{p.id}"
										>{p.name} ({p.username})</a
									>{:else}Not signed in{/if}{l.device ? ` · ${l.device}` : ''}
							</dd>
							<dt class="text-muted">Fix</dt>
							<dd class="min-w-0 space-y-2">
								{#if !l.fix.stillBlocked}
									<span class="text-ok">Already allowed.</span>
								{:else}
									{#if l.fix.canAllow}
										<Button
											size="sm"
											variant="primary"
											onclick={() =>
												act('/admin?/allowRedirect', {
													client: l.client,
													uri: String(l.details.uri)
												})}>Allow this address</Button
										>
									{:else if !l.fix.sameSite}
										<p class="text-xs text-muted">
											This address is on a different site, so it can’t be added from here. Only add
											it if you’re sure the app really uses it.
										</p>
									{:else}
										<p class="text-xs text-muted">
											Config is read-only. Run this, or add the address to {l.fix.source
												? `${l.fix.source.file}:${l.fix.source.line}`
												: 'the client’s file'}:
										</p>
									{/if}
									<CopyField value={l.fix.command} size="sm" boxed={false} />
									{#if !l.fix.canAllow}
										<pre
											class="overflow-x-auto rounded-[10px] bg-card px-3 py-2 font-mono text-[0.75rem] leading-relaxed">{l
												.fix.snippet}</pre>
									{/if}
								{/if}
							</dd>
						{:else}
							{#each Object.entries(l.details) as [k, v] (k)}
								<dt class="truncate text-muted">{k.replace(/_/g, ' ')}</dt>
								<dd
									class="min-w-0 break-words {typeof v === 'object'
										? 'font-mono text-[0.8rem]'
										: ''}"
								>
									{typeof v === 'object' ? JSON.stringify(v) : String(v)}
								</dd>
							{/each}
							<dt class="text-muted">By</dt>
							<dd>
								{#if l.actorId}<a class="hover:underline" href="/admin/people/{l.actorId}"
										>{l.actorName}</a
									>{:else}{l.actorName ?? 'system'}{/if}{l.via
									? ` · ${viaText[l.via] ?? l.via}`
									: ''}
							</dd>
							{#if l.targetId && l.targetId !== l.actorId}
								<dt class="text-muted">About</dt>
								<dd>
									<a class="hover:underline" href="/admin/people/{l.targetId}"
										>{l.targetName ?? personName(l.targetId)?.name ?? l.targetId}</a
									>
								</dd>
							{/if}
							{#if l.client}
								<dt class="text-muted">App</dt>
								<dd>
									<a class="hover:underline" href="/admin/apps/{encodeURIComponent(l.client)}"
										>{data.apps.find((a) => a.key === l.client)?.name ?? l.client}</a
									>
								</dd>
							{/if}
							{#if l.ip || l.device}
								<dt class="text-muted">From</dt>
								<dd>{[l.device, l.ip].filter(Boolean).join(' · ')}</dd>
							{/if}
						{/if}
						{#if l.ref}
							<dt class="text-muted">Reference</dt>
							<dd class="font-mono text-[0.8rem]">{l.ref}</dd>
						{/if}
						<dt class="text-muted">When</dt>
						<dd>
							{new Date(l.at).toLocaleString(undefined, {
								dateStyle: 'medium',
								timeStyle: 'medium'
							})}
						</dd>
						<dt class="text-muted">Action</dt>
						<dd class="font-mono text-[0.8rem]">{l.action}</dd>
					</dl>
				</div>
			{/if}
		</div>
	{:else}
		<div class="px-5 py-10 text-center text-sm text-muted">
			{#if data.filters.q}Nothing matches “{data.filters.q}”{refQuery
					? '. Reference codes are kept as long as the activity log.'
					: '.'}{:else}Nothing happened in this period.{/if}
		</div>
	{/each}
</div>

{#if data.more}
	<div class="mt-4 flex justify-center">
		<Button
			href={href({ limit: data.filters.limit + 100 })}
			data-sveltekit-noscroll
			data-sveltekit-replacestate>Load more</Button
		>
	</div>
{/if}
<p class="mt-3 hidden text-xs text-faint md:block">
	<kbd>/</kbd> search · <kbd>j</kbd> <kbd>k</kbd> move · <kbd>Enter</kbd> expand
</p>
