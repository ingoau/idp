<script lang="ts">
	import { enhance, deserialize, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { ArrowLeft, Search, TriangleAlert, X } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Section from '#lib/components/portal/Section.svelte';
	import { times, until } from '#lib/components/portal/time.ts';
	import { sudoRetry } from '#lib/components/portal/sudo.ts';

	let { data } = $props();
	const t = $derived(times(data.tz));

	let q = $state('');
	let picked = $state<{ id: string; name: string; username: string } | null>(null);
	let raises = $state<string | null>(null);
	let checking = $state(false);
	let adding = $state(false);
	let removed = $state<Record<string, boolean>>({});
	let invite = $state<{ url: string; expiresAt: number } | null>(null);

	const matches = $derived.by(() => {
		const t = q.trim().toLowerCase();
		if (!t) return [];
		return data.candidates
			.filter((u) => u.name.toLowerCase().includes(t) || u.username.includes(t))
			.slice(0, 6);
	});
	const members = $derived(data.members.filter((m) => !removed[m.id]));
	const first = (n: string) => n.split(' ')[0];

	async function pick(u: { id: string; name: string; username: string }) {
		picked = u;
		q = '';
		raises = null;
		checking = true;
		const body = new FormData();
		body.set('user', u.id);
		const res = await fetch('?/preview', {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const r = deserialize(await res.text());
		checking = false;
		if (r.type === 'success' && picked?.id === u.id)
			raises = (r.data as { preview: { level: string | null } }).preview.level;
	}

	const add: SubmitFunction = ({ formElement, submitter }) => {
		adding = true;
		return async ({ result }) => {
			adding = false;
			if (sudoRetry(result, formElement, submitter)) return;
			if (result.type === 'success') {
				toast(`Added ${picked?.name}`);
				picked = null;
				raises = null;
				await invalidateAll();
			} else
				toast.error(
					(result.type === 'failure' && (result.data?.error as string)) ||
						'That didn’t work. Try again.'
				);
		};
	};

	const remove: SubmitFunction = ({ formData, formElement, submitter }) => {
		const id = String(formData.get('user'));
		removed[id] = true;
		return async ({ result, update }) => {
			if (result.type !== 'success') {
				delete removed[id];
				if (sudoRetry(result, formElement, submitter)) return;
				toast.error(
					(result.type === 'failure' && (result.data?.error as string)) ||
						'That didn’t work. Try again.'
				);
			} else toast(`Removed ${data.members.find((m) => m.id === id)?.name ?? 'them'}`);
			await update({ refreshAll: true });
			// Fresh data has them gone; forget the override so re-adding them shows them again.
			delete removed[id];
		};
	};

	const makeInvite: SubmitFunction = () => {
		return async ({ result }) => {
			if (result.type === 'success')
				invite = (result.data as { invite: { url: string; expiresAt: number } }).invite;
			else
				toast.error(
					(result.type === 'failure' && (result.data?.error as string)) ||
						'That didn’t work. Try again.'
				);
		};
	};
</script>

<svelte:head><title>{data.group.key} · Groups · {data.brand.name}</title></svelte:head>

<div class="max-w-[640px]">
	<a href="/groups" class="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
		<ArrowLeft class="size-3.5" /> Groups
	</a>
	<h1 class="text-[1.9rem] font-bold tracking-tight break-words">{data.group.key}</h1>
	<p class="mt-1 text-sm text-muted">
		{[data.group.description, data.group.apps.length ? `Opens ${data.group.apps.join(', ')}` : null]
			.filter(Boolean)
			.join(' · ')}
	</p>

	<Section title="Add someone" class="!mt-8">
		<div class="idp-card p-4">
			{#if picked}
				<div class="flex items-center gap-3">
					<Avatar name={picked.name} size={32} />
					<div class="min-w-0 flex-1 leading-tight">
						<div class="text-sm font-semibold">{picked.name}</div>
						<div class="text-xs text-muted">@{picked.username}</div>
					</div>
					<button
						class="rounded-md p-1 text-faint hover:text-ink"
						aria-label="Pick someone else"
						onclick={() => (picked = null)}
					>
						<X class="size-4" />
					</button>
				</div>
				{#if raises}
					<p
						class="mt-3 flex items-start gap-2 rounded-[10px] bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
					>
						<TriangleAlert class="mt-0.5 size-4 shrink-0" />
						<span>
							{first(picked.name)} will need to set up
							<Mark type="underline">
								{raises === 'strong' ? 'a passkey' : 'a second way to sign in'}
							</Mark>
							next time they sign in.
						</span>
					</p>
				{/if}
				<form method="POST" action="?/add" use:enhance={add} class="mt-3 flex justify-end">
					<input type="hidden" name="user" value={picked.id} />
					<Button type="submit" variant="primary" size="sm" loading={adding || checking}>
						Add to {data.group.key}
					</Button>
				</form>
			{:else}
				<label class="relative block">
					<Search class="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint" />
					<input
						class="idp-input !pl-10"
						placeholder="Find someone by name"
						bind:value={q}
						autocomplete="off"
					/>
				</label>
				{#if q.trim()}
					<div class="mt-2 flex flex-col">
						{#each matches as u (u.id)}
							<button
								class="flex items-center gap-3 rounded-[10px] px-2 py-2 text-left hover:bg-field"
								onclick={() => pick(u)}
							>
								<Avatar name={u.name} size={26} />
								<span class="text-sm font-medium">{u.name}</span>
								<span class="text-xs text-muted">@{u.username}</span>
							</button>
						{:else}
							<p class="px-2 py-2 text-sm text-muted">Nobody else matches “{q}”.</p>
						{/each}
					</div>
				{/if}
			{/if}
		</div>
		{#if data.canInvite}
			<div class="mt-3 flex flex-col gap-3">
				{#if invite}
					<div class="idp-card p-4">
						<p class="mb-3 text-sm text-ink-2">
							Send this link to someone new. It works once and expires in {until(invite.expiresAt)}.
							<strong class="font-semibold text-ink">You won’t see it again.</strong>
						</p>
						<CopyField value={invite.url} size="sm" />
					</div>
				{:else}
					<form
						method="POST"
						action="?/invite"
						use:enhance={makeInvite}
						class="flex items-center justify-between gap-3 text-sm text-muted"
					>
						<span>Someone without an account?</span>
						<Button type="submit" size="sm">Make an invite link</Button>
					</form>
				{/if}
			</div>
		{/if}
	</Section>

	<Section title="Members · {members.length}">
		{#if members.length}
			<div class="idp-card idp-list">
				{#each members as m (m.id)}
					<div class="flex items-center gap-3 px-4 py-3">
						<Avatar name={m.name} src={m.avatar} size={30} />
						<div class="min-w-0 flex-1 leading-tight">
							<div class="truncate text-sm font-semibold {m.disabled ? 'text-muted' : ''}">
								{m.name}
							</div>
							<div class="truncate text-xs text-muted">
								@{m.username}{m.disabled ? ' · turned off' : ''} · {m.synced
									? `synced from ${m.syncedFrom}`
									: `added ${t.day(m.addedAt)}`}
							</div>
						</div>
						{#if m.synced}
							<span class="text-xs text-faint" title="Managed by {m.syncedFrom}">Synced</span>
						{:else}
							<form method="POST" action="?/remove" use:enhance={remove}>
								<input type="hidden" name="user" value={m.id} />
								<button class="text-sm text-muted hover:text-danger">Remove</button>
							</form>
						{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="idp-card px-5 py-6 text-sm text-muted">Nobody’s in this group yet.</div>
		{/if}
	</Section>
</div>
