<script lang="ts">
	import { Check, Circle, TriangleAlert, Mail, Link2 } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import SourceRef from '#lib/components/admin/SourceRef.svelte';
	import { act, ago } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	type Link = {
		id: string;
		username: string;
		name: string;
		email: string | null;
		url: string;
		expiresAt: number;
		emailed: boolean;
	};

	const host = (u: string | null) => (u ? new URL(u).host : '');
	const phases = [
		['prepare', 'Prepare', 'next_url set; people make passkeys for the new address'],
		['cutover', 'Cut over', 'url swapped; apps switch issuer'],
		['grace', 'Grace', 'old address only hands people over'],
		['close', 'Close out', 'remove previous_urls']
	] as const;
	const current = $derived(
		data.info.phase === 'prepare'
			? 0
			: data.info.phase === 'grace'
				? data.clients.every((c) => c.done)
					? 2
					: 1
				: -1
	);
	const waiting = $derived(data.users.filter((u) => !u.migrated));
	let selected = $state<string[]>([]);
	let links = $state<Link[]>([]);
	let busy = $state<'' | 'links' | 'remind'>('');

	const toggle = (id: string) =>
		(selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
	const ids = () => (selected.length ? selected : waiting.map((u) => u.id));

	async function makeLinks(email: boolean) {
		busy = 'links';
		const r = await act('?/links', { id: ids(), email }, { reveal: false });
		if (r.ok) links = (r.data?.links as Link[]) ?? [];
		busy = '';
	}
	async function remind() {
		busy = 'remind';
		await act('?/remind', { id: ids() });
		busy = '';
	}
	const yaml = $derived(`server:\n  url: ${data.url}\n  next_url: https://id.new.example`);
</script>

<svelte:head><title>Migration · Admin</title></svelte:head>

<div class="flex flex-wrap items-end justify-between gap-4">
	<div>
		<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Moving to a new address</h1>
		{#if data.info.newUrl}
			<p class="mt-1 text-ink-2">
				{data.info.oldUrls.map(host).join(', ')} →
				<span class="font-semibold text-ink">{host(data.info.newUrl)}</span>
			</p>
		{/if}
	</div>
	<SourceRef source={data.source} />
</div>

{#if data.info.phase === 'none'}
	<div class="idp-card mt-6 max-w-[640px] p-6">
		<h2 class="text-lg font-semibold">Nothing is moving</h2>
		<p class="mt-2 text-sm leading-relaxed text-ink-2">
			To move idp to another address, set <code>server.next_url</code>. The current address stays
			the issuer while people sign in once and make a passkey for the new one. Then swap
			<code>url</code> and <code>next_url</code>, keeping the old one in <code>previous_urls</code> until
			everyone has moved.
		</p>
		<div class="mt-4"><CopyField value={yaml} size="sm" boxed={false} /></div>
	</div>
{:else}
	<!-- Steps -->
	<ol class="mt-6 grid gap-3 md:grid-cols-4">
		{#each phases as [key, label, hint], i (key)}
			<li class="idp-card px-4 py-3 {i === current ? '' : 'opacity-80'}">
				<div class="flex items-center gap-2 text-sm font-semibold">
					{#if i < current}<Check class="size-4 text-accent" />{:else}<Circle
							class="size-4 text-faint"
						/>{/if}
					{#if i === current}<Mark type="highlight">{label}</Mark>{:else}{label}{/if}
				</div>
				<div class="mt-1 text-xs text-muted">{hint}</div>
			</li>
		{/each}
	</ol>

	{#if !data.info.oldRpIds.length}
		<div class="idp-card mt-5 p-5 text-sm text-ink-2">
			Passkeys carry over: the relying party ID <code>{data.info.newRpId}</code> covers both addresses,
			so nobody needs to do anything.
		</div>
	{:else}
		<!-- Counts -->
		<div class="mt-5 grid grid-cols-3 gap-3 md:max-w-[640px]">
			<div class="idp-card px-4 py-3">
				<div class="text-2xl font-bold">{data.counts.moved}</div>
				<div class="text-xs text-muted">moved</div>
			</div>
			<div class="idp-card px-4 py-3">
				<div class="text-2xl font-bold">{data.counts.waiting}</div>
				<div class="text-xs text-muted">not yet</div>
			</div>
			<div class="idp-card px-4 py-3">
				<div class="text-2xl font-bold">
					{#if data.counts.passkeyOnly}<Mark type="underline">
							{data.counts.passkeyOnly}
						</Mark>{:else}0{/if}
				</div>
				<div class="text-xs text-muted">passkey-only, not yet</div>
			</div>
		</div>

		{#if data.info.phase === 'grace' && data.counts.passkeyOnly}
			<div
				class="mt-5 flex gap-3 rounded-[14px] border border-amber-300/60 bg-todo/40 px-4 py-3 text-sm md:max-w-[640px]"
			>
				<TriangleAlert class="mt-0.5 size-4 shrink-0" />
				<p>
					Removing <code>previous_urls</code> now would leave
					<span class="font-semibold">
						{data.counts.passkeyOnly} passkey-only {data.counts.passkeyOnly === 1
							? 'person'
							: 'people'}
					</span>
					unable to sign in. Send them setup links first; otherwise they’ll need the normal recovery paths.
				</p>
			</div>
		{/if}
	{/if}

	<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
		<!-- People -->
		{#if data.info.oldRpIds.length}
			<section>
				<div class="flex flex-wrap items-center justify-between gap-3">
					<h2 class="text-lg font-semibold">People with passkeys for the old address</h2>
					<div class="flex gap-2">
						{#if data.email}
							<Button
								size="sm"
								loading={busy === 'remind'}
								disabled={!waiting.length}
								onclick={remind}
							>
								{#snippet icon()}<Mail class="size-3.5" />{/snippet}
								Remind {selected.length || 'all'}
							</Button>
						{/if}
						<Button
							size="sm"
							variant="primary"
							loading={busy === 'links'}
							disabled={!waiting.length}
							onclick={() => makeLinks(false)}
						>
							{#snippet icon()}<Link2 class="size-3.5" />{/snippet}
							Setup links for {selected.length || 'all'}
						</Button>
					</div>
				</div>
				<div class="idp-card mt-3 overflow-hidden">
					<table class="w-full text-sm">
						<thead>
							<tr class="border-b border-line text-left text-xs text-muted">
								<th class="w-10 py-2.5 pl-4"></th>
								<th class="font-medium">Person</th>
								<th class="font-medium">Passkeys</th>
								<th class="font-medium max-md:hidden">Last seen</th>
								<th class="pr-4"></th>
							</tr>
						</thead>
						<tbody>
							{#each data.users as u (u.id)}
								<tr
									class="border-b border-line-soft last:border-0 {u.passkeyOnly && !u.migrated
										? 'bg-todo/15'
										: ''}"
								>
									<td class="py-3 pl-4">
										{#if !u.migrated}
											<input
												type="checkbox"
												class="size-4 accent-current"
												checked={selected.includes(u.id)}
												onchange={() => toggle(u.id)}
												aria-label="Select {u.name}"
											/>
										{/if}
									</td>
									<td>
										<a href="/admin/people/{u.id}" class="flex items-center gap-3">
											<Avatar name={u.name} seed={u.username} size={28} />
											<span class="leading-tight">
												<span class="block font-semibold">{u.name}</span>
												<span class="block text-xs text-muted">
													@{u.username}{u.email ? '' : ' · no email'}
												</span>
											</span>
										</a>
									</td>
									<td class="text-ink-2">{u.oldKeys} old · {u.newKeys} new</td>
									<td class="text-ink-2 max-md:hidden">{ago(u.lastSeenAt)}</td>
									<td class="pr-4 text-right whitespace-nowrap">
										{#if u.migrated}<Pill tone="ok">Moved</Pill>
										{:else if u.passkeyOnly}<span class="text-xs font-medium">
												<Mark type="underline">Passkey only</Mark>
											</span>
										{:else}<Pill>Not yet</Pill>{/if}
									</td>
								</tr>
							{:else}
								<tr>
									<td colspan="5" class="px-5 py-8 text-center text-muted">
										Nobody has a passkey for the old address.
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="mt-2 text-xs text-muted">
					Reminders link to {data.info.oldUrls[0]
						? host(data.info.oldUrls[0])
						: 'the old address'}/migrate/start: people sign in with their old passkey there and make
					a new one. Setup links work without the old passkey.
				</p>

				{#if links.length}
					<div class="idp-card mt-5 p-5">
						<div class="flex items-center justify-between">
							<h3 class="font-semibold"><Mark type="box">Setup links</Mark></h3>
							<span class="text-xs text-muted">
								Shown once · expire in {Math.round((links[0].expiresAt - Date.now()) / 86400e3)} days
							</span>
						</div>
						<ul class="mt-4 space-y-3">
							{#each links as l (l.id)}
								<li>
									<div class="mb-1 text-xs text-muted">
										{l.name} · @{l.username}{l.emailed ? ` · emailed to ${l.email}` : ''}
									</div>
									<CopyField value={l.url} size="sm" boxed={false} />
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			</section>
		{/if}

		<!-- Apps checklist -->
		<section>
			<h2 class="text-lg font-semibold">Apps to switch</h2>
			<p class="mt-1 text-xs text-muted">
				{#if data.info.phase === 'prepare'}
					At cutover each app’s issuer changes to {host(data.info.newUrl)}. They tick off on their
					first sign-in against it.
				{:else}
					Change each app’s issuer to {data.info.newUrl}. They tick off on their first sign-in
					against it.
				{/if}
			</p>
			<ul class="idp-card idp-list mt-3">
				{#each data.clients as cl (cl.key)}
					<li class="flex items-center gap-3 px-4 py-2.5 text-sm">
						{#if cl.done}<Check class="size-4 text-accent" />{:else}<Circle
								class="size-4 text-faint"
							/>{/if}
						<span class="min-w-0 flex-1 truncate {cl.done ? 'text-muted' : 'font-medium'}">
							{cl.name}
						</span>
						<span class="text-xs text-faint">
							{cl.issuerSeenAt ? ago(cl.issuerSeenAt) : 'no sign-in yet'}
						</span>
					</li>
				{:else}
					<li class="px-4 py-6 text-center text-sm text-muted">No OIDC apps.</li>
				{/each}
			</ul>
		</section>
	</div>
{/if}
