<script lang="ts">
	import {
		FileText,
		FolderOpen,
		RefreshCw,
		ChevronRight,
		Webhook,
		Globe,
		TriangleAlert
	} from '@lucide/svelte';
	import { Tabs } from 'bits-ui';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import SourceRef from '#lib/components/admin/SourceRef.svelte';
	import DiffView from '#lib/components/admin/config/DiffView.svelte';
	import ConfigEditor from '#lib/components/admin/config/ConfigEditor.svelte';
	import { act, ago, clock } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	let reloading = $state(false);
	let tab = $state('clients');
	let open = $state<string | null>(null);
	let allDiffs = $state(false);

	const l = $derived(data.latest);
	const errFiles = $derived(l ? [...new Set(l.errors.map((p) => p.file).filter(Boolean))] : []);
	// Problems whose line doesn't appear in a diff still need listing.
	const looseErrors = $derived(
		l
			? l.errors.filter(
					(p) =>
						!l.diffs.some(
							(d) =>
								d.file === p.file &&
								d.hunks.some((h) => {
									let n = h.newStart;
									return h.lines.some((x) =>
										x[0] === '-' || x[0] === '\\' ? false : n++ === p.line
									);
								})
						)
				)
			: []
	);
	const groupOpts = $derived(['*', ...data.groupKeys]);

	async function reload() {
		reloading = true;
		await act('/admin?/reload');
		reloading = false;
	}
	async function copy(text: string) {
		await navigator.clipboard.writeText(text).catch(() => {});
		const { toast } = await import('svelte-sonner');
		toast.success('Copied');
	}
</script>

<svelte:head><title>Config · Admin</title></svelte:head>

<div class="flex flex-wrap items-start justify-between gap-3">
	<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Config</h1>
	<div class="flex items-center gap-3 md:mt-2">
		<span class="hidden items-center gap-1.5 font-mono text-xs text-muted sm:inline-flex">
			<FolderOpen class="size-3.5" />{data.dir}
		</span>
		<Button size="sm" loading={reloading} onclick={reload}>
			{#snippet icon()}<RefreshCw class="size-3.5" />{/snippet}Reload now
		</Button>
	</div>
</div>
<p class="mt-1 font-mono text-xs break-all text-muted sm:hidden">{data.dir}</p>

<!-- Mode banner -->
<div class="idp-card mt-5 flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
	<p class="flex-1 text-sm leading-relaxed">
		{#if data.writable}
			<b>Writable mode.</b> Changes you make here are written into the file that defines them, keeping
			comments. Edits need a passkey check.
		{:else}
			<b>Read-only mode.</b> The UI can’t write to config.d. Set <code>config.writable: true</code> to
			edit from here.
		{/if}
	</p>
	{#if !data.writable}
		<div class="flex items-center gap-2">
			<code class="text-[0.8rem]">idp plan</code><Button size="sm" onclick={() => copy('idp plan')}>
				Copy
			</Button>
		</div>
	{/if}
</div>
{#if data.writable && !data.dirWritable}
	<div
		class="mt-3 flex gap-3 rounded-[14px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
	>
		<TriangleAlert class="mt-0.5 size-4 shrink-0" />
		<span>
			<b>config.writable is on, but idp can’t write to {data.dir}.</b> Mount it read-write, or turn writable
			mode off.
		</span>
	</div>
{/if}

<!-- Latest change -->
<section class="mt-7">
	<h2 class="idp-section-title">Latest change</h2>
	<div class="idp-card overflow-hidden">
		{#if !l}
			<p class="px-5 py-5 text-sm text-muted">No changes since idp started.</p>
		{:else}
			<div
				class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-soft px-4 py-3 sm:px-5"
			>
				<span class="size-2 shrink-0 rounded-full {l.ok ? 'bg-ok' : 'bg-danger'}"></span>
				<span class="min-w-0 flex-1 text-sm font-semibold">
					{#if l.ok}
						Applied {ago(l.at).toLowerCase()}{l.files.length ? ` · ${l.files.join(', ')}` : ''}
					{:else}
						Not applied: {l.errors.length}
						{l.errors.length === 1 ? 'problem' : 'problems'}{errFiles.length
							? ` in ${errFiles.join(', ')}`
							: ''}
					{/if}
				</span>
				{#if !l.ok}<span class="text-xs text-muted max-sm:basis-full max-sm:pl-5">
						Still running the last good config
					</span>{/if}
			</div>
			{#if l.diffs.length}
				<div class="flex flex-col gap-4 py-3">
					{#each allDiffs ? l.diffs : l.diffs.slice(0, 3) as d (d.file)}<DiffView
							file={d.file}
							hunks={d.hunks}
							problems={l.errors}
						/>{/each}
					{#if l.diffs.length > 3 && !allDiffs}
						<button
							class="self-start px-4 text-sm text-muted hover:text-ink sm:px-5"
							onclick={() => (allDiffs = true)}
						>
							Show {l.diffs.length - 3} more {l.diffs.length - 3 === 1 ? 'file' : 'files'}
						</button>
					{/if}
				</div>
			{/if}
			{#if looseErrors.length}
				<ul class="space-y-2 border-t border-line-soft px-4 py-3 text-sm sm:px-5">
					{#each looseErrors as p, i (i)}
						<li>
							{#if p.file}<span class="font-mono text-xs text-muted">
									{p.file}{p.line ? `:${p.line}` : ''}
								</span><br />{/if}
							<Mark type="underline" color="#dc2626">
								<span class="text-danger">{p.message}</span>
							</Mark>{#if p.hint}<span class="text-ink-2">. {p.hint}</span>{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if l.ok && l.plan.length}
				<pre
					class="overflow-x-auto border-t border-line-soft px-4 py-3 font-mono text-[0.78rem] leading-relaxed sm:px-5">{l.plan.join(
						'\n'
					)}</pre>
			{:else if l.ok && !l.diffs.length}
				<p class="px-5 py-4 text-sm text-muted">Nothing that idp acts on changed.</p>
			{/if}
		{/if}
		{#if data.currentWarnings.length}
			<ul
				class="space-y-1.5 border-t border-line-soft bg-field/40 px-4 py-3 text-xs text-muted sm:px-5"
			>
				{#each data.currentWarnings as w, i (i)}
					<li>
						<span class="font-semibold text-ink-2">Warning</span>
						{#if w.file}<span class="font-mono">{w.file}{w.line ? `:${w.line}` : ''}</span> ·{/if}
						{w.message}{w.hint ? `. ${w.hint}` : ''}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>

<div class="mt-8 grid gap-8 md:grid-cols-2 md:gap-5">
	<section class="min-w-0">
		<h2 class="idp-section-title">Files</h2>
		<div class="idp-card idp-list">
			{#each data.files as f (f.rel)}
				<div class="flex items-start gap-3 px-4 py-3 sm:px-5">
					<FileText class="mt-0.5 size-4 shrink-0 text-faint" />
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							<span class="font-mono text-[0.8rem]">{f.rel}</span>
							{#if f.uiChangedAt}<Pill tone="warn">changed since startup</Pill>{/if}
						</div>
						{#if f.defines}<div class="mt-0.5 text-xs text-muted">{f.defines}</div>{/if}
					</div>
				</div>
			{:else}
				<p class="px-5 py-5 text-sm text-muted">
					No YAML files in {data.dir} yet. idp is running on defaults.
				</p>
			{/each}
		</div>
	</section>
	<section class="min-w-0">
		<h2 class="idp-section-title">Recently applied</h2>
		<div class="idp-card idp-list">
			{#each data.events as e (e.id)}
				<div class="flex items-start gap-3 px-4 py-3 sm:px-5">
					<span class="mt-1.5 size-2 shrink-0 rounded-full {e.ok ? 'bg-ok' : 'bg-danger'}"></span>
					<div class="min-w-0 flex-1">
						<div class="truncate text-sm font-semibold">
							{e.files.length ? e.files.join(', ') : 'Startup / reload'}
						</div>
						<div class="text-xs text-muted">{clock(e.at)} · {e.description}</div>
					</div>
				</div>
			{:else}
				<p class="px-5 py-5 text-sm text-muted">Nothing applied yet.</p>
			{/each}
		</div>
	</section>
</div>

<section class="mt-8">
	<div class="flex flex-wrap items-baseline justify-between gap-x-3">
		<h2 class="idp-section-title">
			<code class="text-[0.95rem] whitespace-nowrap">idp plan</code>
		</h2>
		<span class="mb-2 text-xs text-muted">What applying the files on disk would change now</span>
	</div>
	<div class="idp-card overflow-hidden">
		<pre
			class="max-h-72 overflow-auto px-4 py-3 font-mono text-[0.78rem] leading-relaxed sm:px-5 {data.planOk
				? ''
				: 'text-danger'}">{data.planText}</pre>
		<div class="flex justify-end border-t border-line-soft px-4 py-2">
			<Button size="sm" onclick={() => copy(data.planText)}>Copy</Button>
		</div>
	</div>
</section>

<section class="mt-8">
	<h2 class="idp-section-title">Edit from here</h2>
	{#if !data.writable}
		<div class="rounded-card border border-dashed border-line px-5 py-4 text-sm text-ink-2">
			Apps and groups are edited in their YAML files. With <code>config.writable: true</code> you could
			change levels, who can open an app and who can ask to join a group right here.
		</div>
	{:else}
		<Tabs.Root bind:value={tab}>
			<Tabs.List class="mb-3 flex gap-2">
				{#each [['clients', `Apps · ${data.clients.length}`], ['groups', `Groups · ${data.groups.length}`]] as [k, label] (k)}
					<Tabs.Trigger
						value={k}
						class="h-8 rounded-full border border-line bg-card px-3 text-[0.8rem] font-medium text-ink-2 hover:border-faint data-[state=active]:border-ink data-[state=active]:bg-ink data-[state=active]:text-page"
					>
						{label}
					</Tabs.Trigger>
				{/each}
			</Tabs.List>
			<Tabs.Content value="clients" class="idp-card idp-list overflow-hidden">
				{#each data.clients as cl (cl.key)}
					{@const id = `c:${cl.key}`}
					<div>
						<button
							class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-field/40 sm:px-5"
							onclick={() => (open = open === id ? null : id)}
							aria-expanded={open === id}
						>
							<ChevronRight
								class="size-4 shrink-0 text-faint transition-transform {open === id
									? 'rotate-90'
									: ''}"
							/>
							<span class="min-w-0 flex-1">
								<span class="font-semibold">{cl.name}</span>
								<span class="font-mono text-xs text-muted">{cl.key}</span>
							</span>
							<SourceRef source={cl.source} class="max-sm:hidden" />
						</button>
						{#if open === id}
							<div class="idp-list border-t border-line-soft bg-field/30">
								<ConfigEditor
									section="clients"
									key={cl.key}
									field="level"
									kind="level"
									label="Level"
									value={cl.level}
									writable
								/>
								<ConfigEditor
									section="clients"
									key={cl.key}
									field="allowed_groups"
									kind="list"
									label="Who can open it"
									value={cl.allowedGroups}
									options={groupOpts}
									writable
								/>
								<ConfigEditor
									section="clients"
									key={cl.key}
									field="category"
									kind="string"
									label="Category"
									value={cl.category}
									options={data.categories}
									placeholder="Media"
									writable
								/>
							</div>
						{/if}
					</div>
				{/each}
			</Tabs.Content>
			<Tabs.Content value="groups" class="idp-card idp-list overflow-hidden">
				{#each data.groups as g (g.key)}
					{@const id = `g:${g.key}`}
					<div>
						<button
							class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-field/40 sm:px-5"
							onclick={() => (open = open === id ? null : id)}
							aria-expanded={open === id}
						>
							<ChevronRight
								class="size-4 shrink-0 text-faint transition-transform {open === id
									? 'rotate-90'
									: ''}"
							/>
							<span class="min-w-0 flex-1 truncate">
								<span class="font-semibold">{g.key}</span>
								<span class="text-xs text-muted">{g.description}</span>
							</span>
							<SourceRef source={g.source} class="max-sm:hidden" />
						</button>
						{#if open === id}
							<div class="idp-list border-t border-line-soft bg-field/30">
								<ConfigEditor
									section="groups"
									key={g.key}
									field="description"
									kind="string"
									label="Description"
									value={g.description}
									writable
								/>
								<ConfigEditor
									section="groups"
									key={g.key}
									field="requestable_by"
									kind="list"
									label="Who can ask to join"
									value={g.requestableBy}
									options={groupOpts}
									writable
								/>
								<ConfigEditor
									section="groups"
									key={g.key}
									field="request_expiry"
									kind="duration"
									label="Requests expire"
									value={g.requestExpiry}
									placeholder="14d"
									hint="e.g. 14d"
									writable
								/>
								<ConfigEditor
									section="groups"
									key={g.key}
									field="leavable"
									kind="bool"
									label="Members can leave"
									value={g.leavable}
									writable
								/>
							</div>
						{/if}
					</div>
				{/each}
			</Tabs.Content>
		</Tabs.Root>
	{/if}
</section>

<section class="mt-8 grid gap-3 sm:grid-cols-2">
	<a
		href="/admin/activity/webhooks"
		class="idp-card flex items-center gap-3 px-5 py-4 hover:border-faint"
	>
		<Webhook class="size-5 text-muted" />
		<span class="flex-1">
			<span class="block font-semibold">Webhook deliveries</span><span class="text-xs text-muted">
				What was sent, what failed, retry
			</span>
		</span>
		<ChevronRight class="size-4 text-faint" />
	</a>
	{#if data.migration}
		<a
			href="/admin/migration"
			class="idp-card flex items-center gap-3 px-5 py-4 hover:border-faint"
		>
			<Globe class="size-5 text-muted" />
			<span class="flex-1">
				<span class="block font-semibold">Domain migration</span><span class="text-xs text-muted">
					Who has moved to the new address
				</span>
			</span>
			<ChevronRight class="size-4 text-faint" />
		</a>
	{/if}
</section>
