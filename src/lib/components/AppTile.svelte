<!-- An app on the portal: opens it; right-click, Shift+F10 or long-press for Pin/Unpin and
     "Open in new tab". Locked apps show a lock badge and say why to screen readers. -->
<script lang="ts">
	import { ContextMenu } from 'bits-ui';
	import { Lock } from '@lucide/svelte';
	import AppIcon from './AppIcon.svelte';
	let {
		app,
		number,
		pinned = false,
		onpin
	}: {
		app: { name: string; icon: string; iconUrl?: string; url: string; locked: boolean };
		number?: number;
		pinned?: boolean;
		onpin?: () => void;
	} = $props();
	const item =
		'flex cursor-default items-center gap-2.5 rounded-lg px-3 py-2 text-sm outline-none select-none data-highlighted:bg-field';
</script>

{#snippet tile(props: Record<string, unknown>)}
	<a
		{...props}
		href={app.locked ? '/security' : app.url}
		class="group relative flex h-[116px] w-full flex-col items-center justify-center gap-3 rounded-[16px] border border-line bg-card px-2 text-center transition hover:border-faint hover:shadow-[0_6px_20px_-12px_rgba(0,0,0,0.25)] motion-safe:hover:-translate-y-0.5"
		title={app.locked
			? `${app.name} needs a stronger sign-in. Set it up under Security.`
			: app.name}
		aria-keyshortcuts={number ? String(number) : undefined}
	>
		{#if number}<span
				aria-hidden="true"
				class="absolute top-2 right-2 flex size-5 items-center justify-center rounded-md border border-line text-[0.65rem] text-muted"
				>{number}</span
			>{/if}
		<span class="relative {app.locked ? 'grayscale' : ''}">
			<AppIcon icon={app.icon} url={app.iconUrl} name={app.name} size={44} />
			{#if app.locked}<span
					aria-hidden="true"
					class="absolute -right-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-card text-ink-2"
					><Lock class="size-3" strokeWidth={2.2} /></span
				>{/if}
		</span>
		<span
			class="line-clamp-2 max-w-full text-[0.8rem] leading-tight font-semibold break-words hyphens-auto md:text-[0.9rem] {app.locked
				? 'text-ink-2'
				: ''}"
			lang="en">{app.name}</span
		>
		{#if app.locked}<span class="sr-only"
				>. Locked: needs a stronger sign-in. Opens Security to set it up.</span
			>{/if}
	</a>
{/snippet}

{#if onpin}
	<ContextMenu.Root>
		<ContextMenu.Trigger>
			{#snippet child({ props })}{@render tile(props)}{/snippet}
		</ContextMenu.Trigger>
		<ContextMenu.Portal>
			<ContextMenu.Content
				class="z-50 min-w-[190px] rounded-xl border border-line bg-card p-1 shadow-xl"
			>
				<ContextMenu.Item class={item} onSelect={onpin}
					>{pinned ? `Unpin ${app.name}` : `Pin ${app.name}`}</ContextMenu.Item
				>
				{#if !app.locked}<ContextMenu.Item
						class={item}
						onSelect={() => window.open(app.url, '_blank', 'noopener')}
						>Open in new tab</ContextMenu.Item
					>{/if}
			</ContextMenu.Content>
		</ContextMenu.Portal>
	</ContextMenu.Root>
{:else}
	{@render tile({})}
{/if}
