<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { ChevronRight } from '@lucide/svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import Button from '#lib/components/Button.svelte';
	import { listKeys } from '#lib/components/admin/keys.ts';
	import { toast } from 'svelte-sonner';

	let { data } = $props();
	let focus = $state(-1);
	const groups = $derived(data.groups);

	const sub = (g: (typeof data.groups)[number]) =>
		g.isAdmin
			? 'Full admin access'
			: g.synced.length
				? `Synced from ${g.synced.join(', ')}`
				: g.hidden
					? 'Hidden · invite only'
					: g.requestable
						? g.requestableBy.includes('*')
							? 'Anyone can ask to join'
							: `${g.requestableBy.join(', ')} can ask to join`
						: (g.description ?? 'Invite only');
	const opens = (g: (typeof data.groups)[number]) => {
		if (g.isAdmin) return 'Everything';
		if (!g.opens.length) return '—';
		const names = g.opens.map((a) => a.name);
		return names.length > 3
			? `${names.slice(0, 3).join(', ')}, +${names.length - 3}`
			: names.join(', ');
	};
	const template = `groups:\n  book-club:\n    description: Monthly reads\n    requestable_by: ["*"]   # who can ask to join\n    leavable: true\n`;
	async function copy() {
		await navigator.clipboard.writeText(template);
		toast.success('Template copied');
	}

	onMount(() =>
		listKeys({
			count: () => groups.length,
			index: () => focus,
			set: (i) => (focus = i),
			open: (i) => goto(`/admin/groups/${groups[i].key}`)
		})
	);
</script>

<svelte:head><title>Groups · Admin</title></svelte:head>

<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Groups</h1>

<div class="idp-card mt-6 hidden overflow-hidden md:block">
	<table class="w-full text-sm">
		<thead>
			<tr class="border-b border-line text-left text-xs text-muted">
				<th class="py-2.5 pl-5 font-medium">Group</th>
				<th class="font-medium">People</th>
				<th class="font-medium">Managers</th>
				<th class="font-medium">Apps</th>
				<th class="pr-5"></th>
			</tr>
		</thead>
		<tbody>
			{#each groups as g, i (g.key)}
				<tr
					data-row={i}
					class="cursor-pointer border-b border-line-soft last:border-0 hover:bg-field/40 {focus ===
					i
						? 'bg-field/60 shadow-[inset_3px_0_0_var(--idp-ink)]'
						: ''}"
					onclick={() => goto(`/admin/groups/${g.key}`)}
				>
					<td class="py-3 pl-5">
						<a
							href="/admin/groups/{g.key}"
							class="font-semibold"
							onclick={(e) => e.stopPropagation()}
						>
							{g.key}
						</a>
						{#if g.pending}<span class="ml-2">
								<Mark type="circle" padding={[2, 4]}>
									<span
										class="inline-block min-w-3 text-center text-xs font-bold"
										title="{g.pending} waiting"
									>
										{g.pending}
									</span>
								</Mark>
							</span>{/if}
						<div class="text-xs text-muted">{sub(g)}</div>
					</td>
					<td class="font-semibold">{g.members}</td>
					<td class="text-ink-2">
						{g.managers.map((m) => m.name.split(' ')[0]).join(', ') || '—'}
					</td>
					<td class="max-w-[300px] truncate pr-4 text-ink-2">{opens(g)}</td>
					<td class="pr-5 text-right whitespace-nowrap">
						{#each g.synced as s (s)}<Pill>{s} sync</Pill>{/each}
						{#if g.hidden && !g.isAdmin}<Pill>hidden</Pill>{/if}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<div class="idp-card idp-list mt-5 md:hidden">
	{#each groups as g (g.key)}
		<a href="/admin/groups/{g.key}" class="flex items-center gap-3 px-4 py-3.5">
			<div class="min-w-0 flex-1">
				<div class="font-semibold">
					{g.key}
					{#if g.pending}<span class="ml-1.5">
							<Mark type="circle" padding={[2, 4]}>
								<span class="inline-block min-w-3 text-center text-xs font-bold">{g.pending}</span>
							</Mark>
						</span>{/if}
				</div>
				<div class="truncate text-xs text-muted">
					{g.members}
					{g.members === 1 ? 'person' : 'people'} · {sub(g)}
				</div>
			</div>
			<ChevronRight class="size-4 text-faint" />
		</a>
	{/each}
</div>

<div
	class="mt-6 flex flex-col gap-4 rounded-[14px] border border-dashed border-line px-5 py-4 md:flex-row md:items-center"
>
	<p class="flex-1 text-sm leading-relaxed text-ink-2">
		Groups and their rules live in config. Here you manage who’s in them. To add a group, add it
		under <code>groups:</code> in any file in config.d{data.file
			? ` (for example ${data.file})`
			: ''}.
	</p>
	<div class="flex items-center gap-3">
		<code class="hidden text-xs text-muted lg:block">groups: &lt;name&gt;: …</code>
		<Button size="sm" onclick={copy}>Copy template</Button>
	</div>
</div>
