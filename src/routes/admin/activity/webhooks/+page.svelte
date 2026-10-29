<script lang="ts">
	import { ChevronDown, ArrowLeft } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import { toast } from 'svelte-sonner';
	import SourceRef from '#lib/components/admin/SourceRef.svelte';
	import { act, ago, clock } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	let expanded = $state<string[]>([]);
	const toggle = (id: string) =>
		(expanded = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id]);
	const total = $derived(Object.values(data.counts).reduce((a, b) => a + b, 0));
	const chips = $derived([
		{ value: '', label: 'All', n: total },
		{ value: 'failed', label: 'Failed', n: data.counts.failed ?? 0 },
		{ value: 'pending', label: 'Pending', n: data.counts.pending ?? 0 },
		{ value: 'delivered', label: 'Delivered', n: data.counts.delivered ?? 0 }
	]);
	const tone = (s: string) =>
		(s === 'delivered' ? 'ok' : s === 'failed' ? 'danger' : 'warn') as 'ok' | 'danger' | 'warn';
	const template = `webhooks:\n  alerts:\n    url: https://ntfy.home.example/idp\n    events: [user.created, group.join_requested, factor.added]\n`;
	async function copyTemplate() {
		try {
			await navigator.clipboard.writeText(template);
			toast.success('Copied');
		} catch {
			toast.error('Couldn’t copy. Select it and copy by hand.');
		}
	}
	const retry = (id: string) => act('/admin?/retryWebhook', { id });
</script>

<svelte:head><title>Webhook deliveries · Admin</title></svelte:head>

<a href="/admin/activity" class="inline-flex items-center gap-1 text-sm text-muted hover:text-ink"
	><ArrowLeft class="size-3.5" /> Activity</a
>
<h1 class="mt-1 text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Webhook deliveries</h1>
<p class="mt-1 text-sm text-muted">
	Signed with a secret derived from your master key. Failed deliveries are retried with backoff for
	up to 24 hours.
</p>

{#if data.webhooks.length}
	<section class="mt-6">
		<h2 class="idp-section-title">Webhooks</h2>
		<div class="idp-card idp-list">
			{#each data.webhooks as w (w.key)}
				<div class="flex flex-col gap-1 px-5 py-3.5 md:flex-row md:items-center md:gap-4">
					<div class="min-w-0 flex-1">
						<div class="font-semibold">{w.key}</div>
						<div class="truncate font-mono text-xs text-muted">{w.url}</div>
					</div>
					<div class="text-xs text-muted md:max-w-[40%] md:text-right">
						{w.events.length ? w.events.join(', ') : 'All events'}
					</div>
					<SourceRef source={w.source} />
				</div>
			{/each}
		</div>
	</section>

	<section class="mt-8">
		<div class="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 md:mx-0 md:px-0">
			{#each chips as c (c.value)}
				<a
					href={c.value ? `?status=${c.value}` : '?'}
					data-sveltekit-replacestate
					data-sveltekit-noscroll
					class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium {data.status ===
					c.value
						? 'border-ink bg-ink text-page'
						: 'border-line bg-card text-ink-2 hover:border-faint'}"
					>{c.label} <span class="text-xs opacity-70">{c.n}</span></a
				>
			{/each}
		</div>
		<div class="idp-card idp-list mt-4 overflow-hidden">
			{#each data.deliveries as d (d.id)}
				{@const open = expanded.includes(d.id)}
				<div>
					<div class="flex items-start gap-3 px-4 py-3.5 md:items-center md:px-5">
						<button
							type="button"
							class="flex min-w-0 flex-1 items-start gap-4 text-left md:items-center"
							aria-expanded={open}
							onclick={() => toggle(d.id)}
						>
							<span class="w-14 shrink-0 pt-0.5 text-xs text-muted md:w-16 md:pt-0"
								>{clock(d.createdAt)}</span
							>
							<span class="min-w-0 flex-1">
								<span class="flex flex-wrap items-center gap-2">
									<span class="text-sm font-semibold">{d.event}</span>
									<Pill tone={tone(d.status)}>{d.status}</Pill>
								</span>
								<span class="mt-0.5 block truncate text-xs text-muted">
									to {d.webhook} · {d.attempts}
									{d.attempts === 1 ? 'attempt' : 'attempts'}
									{#if d.status === 'delivered' && d.deliveredAt}
										· delivered {ago(d.deliveredAt).toLowerCase()}{/if}
									{#if d.lastError}
										· {d.lastError}{:else if d.lastStatus}
										· HTTP {d.lastStatus}{/if}
									{#if d.status === 'pending' && d.nextAttemptAt}
										· next try {d.nextAttemptAt <= Date.now()
											? 'now'
											: new Date(d.nextAttemptAt).toLocaleTimeString(undefined, {
													hour: '2-digit',
													minute: '2-digit'
												})}{/if}
								</span>
							</span>
						</button>
						{#if d.status !== 'delivered'}<Button size="sm" onclick={() => retry(d.id)}
								>Retry</Button
							>{/if}
						<button type="button" aria-label="Show payload" onclick={() => toggle(d.id)}
							><ChevronDown
								class="size-4 text-faint transition-transform {open ? 'rotate-180' : ''}"
							/></button
						>
					</div>
					{#if open}
						<div class="px-4 pb-4 md:pr-5 md:pl-[100px]">
							<pre
								tabindex="0"
								class="max-h-[360px] overflow-auto rounded-[12px] bg-field/60 px-4 py-3 font-mono text-[0.75rem] leading-relaxed">{d.payload}</pre>
							<p class="mt-2 font-mono text-xs text-muted">delivery {d.id}</p>
						</div>
					{/if}
				</div>
			{:else}
				<div class="px-5 py-10 text-center text-sm text-muted">
					{data.status
						? `No ${data.status} deliveries.`
						: 'No deliveries yet. They show up here when something happens that a webhook listens for.'}
				</div>
			{/each}
		</div>
	</section>
{:else}
	<section class="mt-6 rounded-card border border-dashed border-line px-5 py-5">
		<p class="text-sm text-ink-2">
			No webhooks yet. Webhooks live in config: add a <code>webhooks:</code> map to any file in config.d
			and idp posts signed JSON to it when people are created, join groups or add a sign-in method.
		</p>
		<div class="relative mt-4">
			<pre
				tabindex="0"
				class="overflow-x-auto rounded-[12px] bg-field/60 px-4 py-3 pr-28 font-mono text-[0.75rem] leading-relaxed">{template}</pre>
			<button
				type="button"
				class="absolute top-2.5 right-2.5 rounded-[9px] border border-line bg-card px-3 py-1 text-sm font-semibold hover:border-faint"
				onclick={copyTemplate}>Copy template</button
			>
		</div>
	</section>
	{#if data.deliveries.length}
		<p class="mt-4 text-sm text-muted">
			{data.deliveries.length} older deliveries belong to webhooks that are no longer in config.
		</p>
	{/if}
{/if}
