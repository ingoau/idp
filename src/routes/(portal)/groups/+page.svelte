<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { ArrowRight } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import Doodle from '#lib/components/Doodle.svelte';
	import Section from '#lib/components/portal/Section.svelte';
	import { times, until } from '#lib/components/portal/time.ts';
	import { sudoRetry } from '#lib/components/portal/sudo.ts';

	let { data } = $props();
	const t = $derived(times(data.tz));

	// Optimistic state: rows hidden or flipped before the server answers.
	let decided = $state<Record<string, 'approve' | 'deny'>>({});
	let left = $state<Record<string, boolean>>({});
	let asked = $state<Record<string, boolean>>({});

	const reviews = $derived(data.reviews.filter((r) => !decided[r.id]));

	function optimistic(
		apply: (fd: FormData) => () => void,
		done?: (fd: FormData) => string | null
	): SubmitFunction {
		return ({ formData, formElement, submitter }) => {
			const undo = apply(formData);
			return async ({ result, update }) => {
				if (result.type === 'failure') {
					undo();
					if (sudoRetry(result, formElement, submitter)) return;
					const d = result.data as { error?: string; stepup?: boolean; level?: string } | undefined;
					if (d?.stepup)
						toast(d.error ?? 'Confirm it’s you first', {
							action: {
								label: 'Continue',
								onClick: () =>
									location.assign(
										`/signin?return_to=/groups&level=${encodeURIComponent(d.level ?? 'mfa')}`
									)
							}
						});
					else toast.error(d?.error ?? 'That didn’t work. Try again.');
				} else if (result.type === 'error') {
					undo();
					toast.error('That didn’t work. Try again.');
				} else {
					const msg = done?.(formData);
					if (msg) toast(msg);
				}
				await update({ reset: false, refreshAll: true });
				// The server's answer is in `data` now; drop the optimistic overrides so a later
				// change (re-added, request turned down) shows up.
				if (result.type === 'success') undo();
			};
		};
	}

	const decide = (kind: 'approve' | 'deny') =>
		optimistic(
			(fd) => {
				const id = String(fd.get('id'));
				decided[id] = kind;
				return () => delete decided[id];
			},
			(fd) => {
				const r = data.reviews.find((x) => x.id === fd.get('id'));
				return r
					? kind === 'approve'
						? `${r.name.split(' ')[0]} is in ${r.group}`
						: `Request from ${r.name.split(' ')[0]} declined`
					: null;
			}
		);
	const leave = optimistic(
		(fd) => {
			const g = String(fd.get('group'));
			left[g] = true;
			return () => delete left[g];
		},
		(fd) => `You left ${fd.get('group')}`
	);
	const ask = optimistic((fd) => {
		const g = String(fd.get('group'));
		asked[g] = true;
		return () => delete asked[g];
	});
	const withdraw = optimistic((fd) => {
		const g = String(fd.get('group'));
		asked[g] = false;
		return () => delete asked[g];
	});
	const isAsked = (g: { key: string; requestId: string | null }) => asked[g.key] ?? !!g.requestId;
</script>

<svelte:head><title>Groups · {data.brand.name}</title></svelte:head>

<div class="max-w-[640px]">
	<h1 class="mb-8 text-[1.9rem] font-bold tracking-tight">Groups</h1>

	{#if reviews.length}
		<Section title="Requests to review" count={reviews.length}>
			<div class="idp-card idp-list">
				{#each reviews as r (r.id)}
					<div class="flex flex-wrap items-center gap-x-3 gap-y-3 px-4 py-3.5">
						<Avatar name={r.name} size={30} />
						<div class="min-w-0 flex-1">
							<div class="text-sm">
								<span class="font-semibold">{r.name}</span> wants to join
								<span class="font-semibold">{r.group}</span>
							</div>
							<div class="text-xs text-muted">{t.ago(r.at)} · expires in {until(r.expiresAt)}</div>
						</div>
						<div class="flex w-full gap-2 sm:w-auto">
							<form
								method="POST"
								action="?/deny"
								use:enhance={decide('deny')}
								class="flex-1 sm:flex-none"
							>
								<input type="hidden" name="id" value={r.id} />
								<Button type="submit" size="sm" block>Deny</Button>
							</form>
							<form
								method="POST"
								action="?/approve"
								use:enhance={decide('approve')}
								class="flex-1 sm:flex-none"
							>
								<input type="hidden" name="id" value={r.id} />
								<Button type="submit" size="sm" variant="primary" block>Approve</Button>
							</form>
						</div>
					</div>
				{/each}
			</div>
		</Section>
	{/if}

	<Section title="Your groups">
		{#if data.mine.filter((g) => !left[g.key]).length}
			<div class="idp-card idp-list">
				{#each data.mine.filter((g) => !left[g.key]) as g (g.key)}
					<div class="flex items-center gap-3 px-4 py-3.5">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">{g.key}</div>
							<div class="text-xs text-muted">
								{[
									g.manager ? 'Manager' : 'Member',
									g.members !== null
										? `${g.members} ${g.members === 1 ? 'member' : 'members'}`
										: null,
									g.how,
									g.apps.join(', ') || null
								]
									.filter(Boolean)
									.join(' · ')}
							</div>
						</div>
						{#if g.manager}
							<a
								href="/groups/{g.key}"
								class="flex shrink-0 items-center gap-1 text-sm font-semibold hover:underline"
							>
								<span class="hidden sm:inline">Manage members</span><span class="sm:hidden"
									>Manage</span
								>
								<ArrowRight class="size-3.5" />
							</a>
						{:else if g.leavable}
							<form method="POST" action="?/leave" use:enhance={leave}>
								<input type="hidden" name="group" value={g.key} />
								<Button type="submit" size="sm">Leave</Button>
							</form>
						{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="idp-card flex items-center gap-4 px-5 py-5">
				<Doodle kind="box" size={48} />
				<p class="text-sm text-ink-2">
					You’re not in any groups yet. Groups decide which apps you can open.
				</p>
			</div>
		{/if}
	</Section>

	{#if data.lookAfter.length}
		<Section title="Groups you look after">
			<div class="idp-card idp-list">
				{#each data.lookAfter as g (g.key)}
					<a href="/groups/{g.key}" class="flex items-center gap-3 px-4 py-3.5 hover:bg-field/40">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">{g.key}</div>
							<div class="text-xs text-muted">
								{[
									`${g.members} ${g.members === 1 ? 'member' : 'members'}`,
									g.apps.join(', ') || null
								]
									.filter(Boolean)
									.join(' · ')}
							</div>
						</div>
						<span class="flex shrink-0 items-center gap-1 text-sm font-semibold"
							><span class="hidden sm:inline">Manage members</span><span class="sm:hidden"
								>Manage</span
							>
							<ArrowRight class="size-3.5" /></span
						>
					</a>
				{/each}
			</div>
		</Section>
	{/if}

	{#if data.requestable.length}
		<Section title="Groups you can ask to join">
			<div class="idp-card idp-list">
				{#each data.requestable as g (g.key)}
					<div class="flex items-center gap-3 px-4 py-3.5">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">{g.key}</div>
							{#if g.about}<div class="text-xs text-muted">{g.about}</div>{/if}
							{#if isAsked(g)}<div class="mt-0.5 text-xs text-muted sm:hidden">
									Requested · waiting for a manager
								</div>{/if}
						</div>
						{#if isAsked(g)}
							<span class="hidden text-xs text-muted sm:inline"
								>Requested · waiting for a manager</span
							>
							{#if g.requestId}
								<form method="POST" action="?/withdraw" use:enhance={withdraw}>
									<input type="hidden" name="id" value={g.requestId} />
									<input type="hidden" name="group" value={g.key} />
									<button class="idp-tap text-xs text-muted hover:text-ink hover:underline"
										>Withdraw</button
									>
								</form>
							{/if}
						{:else}
							<form method="POST" action="?/ask" use:enhance={ask}>
								<input type="hidden" name="group" value={g.key} />
								<Button type="submit" size="sm">Ask to join</Button>
							</form>
						{/if}
					</div>
				{/each}
			</div>
		</Section>
	{/if}
</div>
