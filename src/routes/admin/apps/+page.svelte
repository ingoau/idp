<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { ChevronRight } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Button from '#lib/components/Button.svelte';
	import LevelBadge from '#lib/components/LevelBadge.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import { listKeys } from '#lib/components/admin/keys.ts';

	let { data } = $props();
	let focus = $state(-1);
	const apps = $derived(data.apps);
	const kind: Record<string, string> = {
		oidc: 'OIDC',
		'forward-auth': 'Forward auth',
		ldap: 'LDAP',
		bookmark: 'Bookmark'
	};
	const who = (allowed: string[]) =>
		allowed.includes('*') ? 'everyone' : allowed.join(', ') || 'nobody';
	const href = (key: string) => `/admin/apps/${encodeURIComponent(key)}`;

	const template = `clients:\n  my-app:\n    name: My App\n    url: https://app.home.example\n    redirect_uris: [https://app.home.example/oauth/callback]\n    allowed_groups: [family]\n    level: basic\n    # category: Media\n\n# Or just a link (idp does not sign anyone in to it):\n# bookmarks:\n#   wiki:\n#     url: https://wiki.home.example\n`;
	async function copy() {
		await navigator.clipboard.writeText(template);
		toast.success('Template copied. Paste it into any file in config.d');
	}
	onMount(() =>
		listKeys({
			count: () => apps.length,
			index: () => focus,
			set: (i) => (focus = i),
			open: (i) => goto(href(apps[i].key))
		})
	);
</script>

<svelte:head><title>Apps · Admin</title></svelte:head>

<div class="flex items-center justify-between gap-4">
	<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Apps</h1>
	<div class="flex items-center gap-4">
		<span class="hidden text-sm text-muted lg:inline">
			{apps.length} apps from {data.files.length}
			{data.files.length === 1 ? 'file' : 'files'} in config.d
		</span>
		<Button variant="primary" onclick={copy}>
			<span class="max-md:hidden">Copy new app template</span><span class="md:hidden">
				Template
			</span>
		</Button>
	</div>
</div>

<div class="idp-card mt-6 hidden overflow-hidden md:block">
	<table class="w-full text-sm">
		<thead>
			<tr class="border-b border-line text-left text-xs text-muted">
				<th class="py-2.5 pl-5 font-medium">App</th>
				<th class="font-medium">Type</th>
				<th class="font-medium">Level</th>
				<th class="font-medium">Who</th>
				<th class="pr-5"></th>
			</tr>
		</thead>
		<tbody>
			{#each apps as a, i (a.key)}
				<tr
					data-row={i}
					class="cursor-pointer border-b border-line-soft last:border-0 hover:bg-field/40 {focus ===
					i
						? 'bg-field/60 shadow-[inset_3px_0_0_var(--idp-ink)]'
						: ''}"
					onclick={() => goto(href(a.key))}
				>
					<td class="py-2.5 pl-5">
						<a
							href={href(a.key)}
							class="flex items-center gap-3"
							onclick={(e) => e.stopPropagation()}
						>
							<AppIcon icon={a.icon} url={a.iconUrl} name={a.name} size={28} />
							<span class="leading-tight">
								<span class="block font-semibold">{a.name}</span>
								<span class="block text-xs text-muted">
									{a.category ?? (a.hidden ? 'Hidden' : 'Other')}
								</span>
							</span>
						</a>
					</td>
					<td class="text-ink-2">{kind[a.kind] ?? a.kind}</td>
					<td>
						{#if a.kind === 'bookmark'}<span class="text-xs text-muted">
								Link only
							</span>{:else}<LevelBadge level={a.level} />{/if}
					</td>
					<td class="max-w-[240px] truncate pr-4 text-ink-2">{who(a.allowed)}</td>
					<td class="pr-5 text-right text-xs font-medium whitespace-nowrap">
						{#if a.blocked}<Mark type="underline">Redirect blocked ×{a.blocked}</Mark>{/if}
						{#if a.changed}<span class="ml-3">
								<Mark type="circle" padding={[3, 6]}>Changed</Mark>
							</span>{/if}
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>
<p class="mt-3 hidden items-center gap-1.5 text-xs text-faint md:flex">
	<kbd>j</kbd><kbd>k</kbd> move · <kbd>Enter</kbd> open · <kbd>g</kbd><kbd>c</kbd> apps
</p>

<div class="idp-card idp-list mt-5 md:hidden">
	{#each apps as a (a.key)}
		<a href={href(a.key)} class="flex items-center gap-3 px-4 py-3">
			<AppIcon icon={a.icon} url={a.iconUrl} name={a.name} size={34} />
			<div class="min-w-0 flex-1">
				<div class="font-semibold">{a.name}</div>
				<div class="truncate text-xs text-muted">
					{#if a.blocked}<Mark type="underline">Redirect blocked ×{a.blocked}</Mark>{:else}{kind[
							a.kind
						]} · {who(a.allowed)}{/if}
				</div>
			</div>
			{#if a.kind !== 'bookmark'}<LevelBadge level={a.level} />{/if}
			<ChevronRight class="size-4 text-faint" />
		</a>
	{/each}
</div>
