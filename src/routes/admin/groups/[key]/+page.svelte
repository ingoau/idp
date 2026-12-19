<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { ArrowLeft, Check, Search, TriangleAlert } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Button from '#lib/components/Button.svelte';
	import LevelBadge from '#lib/components/LevelBadge.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import SourceRef from '#lib/components/admin/SourceRef.svelte';
	import ConfigEditor from '#lib/components/admin/config/ConfigEditor.svelte';
	import { act, ago } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	const g = $derived(data.group);

	let removed = $state<string[]>([]);
	let decided = $state<string[]>([]);
	let showAll = $state(false);
	$effect(() => {
		void data.members;
		removed = [];
		decided = [];
	});
	const members = $derived(data.members.filter((m) => !removed.includes(m.id)));
	const shown = $derived(showAll ? members : members.slice(0, 8));
	const requests = $derived(data.requests.filter((r) => !decided.includes(r.id)));
	const hide = (list: () => string[], set: (v: string[]) => void, v: string) => () => {
		set([...list(), v]);
		return () => set(list().filter((x) => x !== v));
	};
	const remove = (id: string) =>
		act(
			'/admin?/removeMember',
			{ user: id, group: g.key },
			{
				optimistic: hide(
					() => removed,
					(v) => (removed = v),
					id
				)
			}
		);
	const decide = (id: string, approve: boolean) =>
		act(
			approve ? '/admin?/approve' : '/admin?/deny',
			{ id, group: g.key },
			{
				optimistic: hide(
					() => decided,
					(v) => (decided = v),
					id
				)
			}
		);

	// Add people: pick several, warn about anyone who'll need a passkey.
	let addOpen = $state(false);
	let q = $state('');
	let picked = $state<string[]>([]);
	let raises = $state<{ name: string; level: string }[] | null>(null);
	let busy = $state(false);
	const candidates = $derived(
		data.people.filter(
			(p) =>
				!members.some((m) => m.id === p.id) &&
				(!q ||
					p.name.toLowerCase().includes(q.toLowerCase()) ||
					p.username.includes(q.toLowerCase()))
		)
	);
	// Searched for someone who's already in: say so rather than "Nobody matches".
	const alreadyIn = $derived(
		q
			? members.filter(
					(m) =>
						m.name.toLowerCase().includes(q.toLowerCase()) || m.username.includes(q.toLowerCase())
				)
			: []
	);
	const toggle = (id: string) =>
		(picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
	async function review() {
		busy = true;
		const out: { name: string; level: string }[] = [];
		for (const id of picked) {
			const r = await act(
				'/admin?/checkRaise',
				{ user: id, group: g.key },
				{ success: false, invalidate: false }
			);
			if (r.ok && r.data?.raise)
				out.push({
					name: data.people.find((p) => p.id === id)!.name.split(' ')[0],
					level: String(r.data.raise)
				});
		}
		busy = false;
		if (out.length) raises = out;
		else await add();
	}
	async function add() {
		busy = true;
		const r = await act('/admin?/addMember', { group: g.key, user: picked });
		busy = false;
		if (r.ok) close();
	}
	function close() {
		addOpen = false;
		picked = [];
		raises = null;
		q = '';
	}
	const names = (xs: string[]) =>
		xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
	const fmtDate = (at: number) =>
		new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
	const kind: Record<string, string> = {
		oidc: 'OIDC',
		'forward-auth': 'Forward auth',
		ldap: 'LDAP',
		bookmark: 'Bookmark'
	};
</script>

<svelte:head><title>{g.key} · Admin</title></svelte:head>

<a href="/admin/groups" class="inline-flex items-center gap-1 text-xs text-muted hover:text-ink">
	<ArrowLeft class="size-3.5" /> Groups
</a>
<header class="mt-3 flex items-center justify-between gap-4">
	<div class="min-w-0">
		<h1 class="truncate text-[1.8rem] font-bold tracking-tight">{g.key}</h1>
		{#if g.description}<p class="text-sm text-muted">{g.description}</p>{/if}
	</div>
	<Button variant="primary" onclick={() => (addOpen = true)}>Add people</Button>
</header>

{#if g.synced.length}
	<div
		class="idp-card mt-5 flex flex-col gap-2 px-4 py-3 text-sm md:flex-row md:items-center md:gap-3"
	>
		<Pill>{g.synced.join(', ')} sync</Pill>
		<span class="flex-1">
			Members from {g.synced.join(', ')} join automatically. You can add others by hand too.
		</span>
		{#if data.lastSyncAt}<span class="text-xs text-muted">
				Synced {ago(data.lastSyncAt).toLowerCase()}
			</span>{/if}
	</div>
{/if}

<div class="mt-7 grid gap-7 md:grid-cols-2 md:gap-5">
	<section class="min-w-0">
		<h2 class="idp-section-title">Members · {members.length}</h2>
		<div class="idp-card idp-list">
			{#each requests as r (r.id)}
				<div class="flex flex-wrap items-center gap-3 bg-tint/30 px-4 py-3">
					<Avatar name={r.name} seed={r.username} size={32} />
					<div class="min-w-0 flex-1">
						<a href="/admin/people/{r.userId}" class="font-semibold hover:underline">{r.name}</a>
						<div class="text-xs text-muted">Asked to join {ago(r.at).toLowerCase()}</div>
					</div>
					<Button size="sm" onclick={() => decide(r.id, false)}>Deny</Button>
					<Button size="sm" variant="primary" onclick={() => decide(r.id, true)}>Approve</Button>
				</div>
			{/each}
			{#each shown as m (m.id)}
				<div class="flex items-center gap-3 px-4 py-3">
					<Avatar name={m.name} src={m.avatar} seed={m.username} size={32} />
					<div class="min-w-0 flex-1">
						<a
							href="/admin/people/{m.id}"
							class="font-semibold hover:underline {m.disabled ? 'text-muted' : ''}"
						>
							{m.name}
						</a>{#if m.disabled}<Pill class="ml-2">Disabled</Pill>{/if}
						<div class="text-xs text-muted">
							{[
								m.manager ? 'Manager' : null,
								m.upstream
									? `from ${m.upstream}`
									: m.by
										? `Added by ${m.by.split(' ')[0]}`
										: `Added ${fmtDate(m.addedAt)}`
							]
								.filter(Boolean)
								.join(' · ')}
						</div>
					</div>
					{#if m.upstream}
						<span class="text-xs text-muted">Managed by {m.upstream}</span>
					{:else}
						<button class="text-sm text-muted hover:text-ink" onclick={() => remove(m.id)}>
							Remove
						</button>
					{/if}
				</div>
			{:else}
				{#if !requests.length}<div class="px-4 py-6 text-sm text-muted">Nobody yet.</div>{/if}
			{/each}
			{#if members.length > shown.length}
				<button
					class="w-full px-4 py-2.5 text-left text-xs text-muted hover:text-ink"
					onclick={() => (showAll = true)}
				>
					+{members.length - shown.length} more
				</button>
			{/if}
		</div>
	</section>

	<div class="min-w-0 space-y-7">
		<section>
			<h2 class="idp-section-title">Opens</h2>
			<div class="idp-card idp-list">
				{#if g.isAdmin}
					<div class="px-4 py-3 text-sm">Everything, including this admin area.</div>
				{/if}
				{#each g.opens as a (a.key)}
					<a
						href="/admin/apps/{encodeURIComponent(a.key)}"
						class="flex items-center gap-3 px-4 py-3 hover:bg-field/40"
					>
						<AppIcon icon={a.icon} url={a.iconUrl} name={a.name} size={26} />
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">{a.name}</div>
							<div class="text-xs text-muted">{kind[a.kind] ?? a.kind}</div>
						</div>
						{#if a.kind !== 'bookmark'}<LevelBadge level={a.level} />{/if}
					</a>
				{:else}
					{#if !g.isAdmin}<div class="px-4 py-4 text-sm text-muted">
							No apps list this group in <code>allowed_groups</code> yet.
						</div>{/if}
				{/each}
			</div>
		</section>

		<section>
			<div class="flex items-baseline justify-between gap-3">
				<h2 class="idp-section-title">Rules</h2>
				<SourceRef source={g.source} />
			</div>
			<div class="idp-card idp-list">
				<div class="flex items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold">Managers</div>
						<div class="text-xs text-muted">
							{g.managingGroups.length
								? `members of ${g.managingGroups.join(', ')} · approve requests, add or remove members`
								: 'nobody, so requests come to admins'}
						</div>
					</div>
					<span class="text-right text-sm">
						{g.managers.map((m) => m.name.split(' ')[0]).join(', ') || '—'}
					</span>
				</div>
				<div>
					<ConfigEditor
						section="groups"
						key={g.key}
						field="requestable_by"
						value={g.requestableBy}
						kind="list"
						options={['*', ...data.groupKeys]}
						writable={data.writable}
						label="Who can ask to join"
					/>
				</div>
				{#if g.requestable}
					<div>
						<ConfigEditor
							section="groups"
							key={g.key}
							field="request_expiry"
							value={g.requestExpiry}
							kind="duration"
							writable={data.writable}
							label="Requests expire"
						/>
					</div>
				{/if}
				<div>
					<ConfigEditor
						section="groups"
						key={g.key}
						field="leavable"
						value={g.leavable}
						kind="bool"
						writable={data.writable}
						label="Members can leave"
					/>
				</div>
				{#if g.permissions.length}
					<div class="flex items-start gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">Permissions</div>
							<div class="text-xs text-muted">permissions</div>
						</div>
						<div class="text-right font-mono text-xs leading-relaxed">
							{#each g.permissions as p (p)}<div>{p}</div>{/each}
						</div>
					</div>
				{/if}
				{#if g.hidden}
					<div class="px-4 py-3 text-xs text-muted">
						Hidden from members in the portal (still in claims and LDAP).
					</div>
				{/if}
			</div>
		</section>
	</div>
</div>

<Dialog.Root
	bind:open={addOpen}
	onOpenChange={(o) => {
		if (!o) close();
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-[14vh] left-1/2 z-50 w-[min(460px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[18px] border border-line bg-card shadow-2xl"
		>
			{#if raises}
				<div class="p-6">
					<div class="flex size-10 items-center justify-center rounded-full bg-tint text-accent">
						<TriangleAlert class="size-5" />
					</div>
					<Dialog.Title class="mt-3 text-lg font-bold">
						{names(raises.map((r) => r.name))} will need to set up {raises.some(
							(r) => r.level === 'strong'
						)
							? 'a passkey'
							: 'a second step'}
					</Dialog.Title>
					<Dialog.Description class="mt-1.5 text-sm leading-relaxed text-ink-2">
						{g.key} opens apps that need more than they have now. They’ll be asked next time they sign
						in.
					</Dialog.Description>
					<div class="mt-5 flex justify-end gap-2">
						<Button onclick={() => (raises = null)}>Back</Button>
						<Button variant="primary" loading={busy} onclick={add}>
							Add {picked.length === 1 ? 'them' : `all ${picked.length}`}
						</Button>
					</div>
				</div>
			{:else}
				<Dialog.Title class="sr-only">Add people to {g.key}</Dialog.Title>
				<div class="flex items-center gap-3 border-b border-line px-4">
					<Search class="size-4 text-muted" />
					<input
						class="flex-1 bg-transparent py-4 text-base outline-none"
						data-dialog-search
						placeholder="Add people to {g.key}…"
						bind:value={q}
					/>
				</div>
				<div class="max-h-[340px] overflow-y-auto p-2">
					{#each candidates as p (p.id)}
						<button
							class="flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-sm hover:bg-field"
							onclick={() => toggle(p.id)}
							aria-pressed={picked.includes(p.id)}
						>
							<Avatar name={p.name} seed={p.username} size={26} />
							<span class="flex-1">
								<span class="font-medium">{p.name}</span>
								<span class="text-xs text-muted">@{p.username}</span>
							</span>
							<span
								class="flex size-5 items-center justify-center rounded-md border {picked.includes(
									p.id
								)
									? 'border-ink bg-ink text-page'
									: 'border-line'}"
							>
								{#if picked.includes(p.id)}<Check class="size-3.5" />{/if}
							</span>
						</button>
					{:else}
						<p class="p-3 text-sm text-muted">
							{#if !q}Everyone is already in this group.{:else if alreadyIn.length === 1}{alreadyIn[0].name.split(
									' '
								)[0]}’s already in {g.key}.{:else if alreadyIn.length}They’re already in {g.key}.{:else}Nobody
								matches.{/if}
						</p>
					{/each}
				</div>
				<div class="flex items-center justify-between border-t border-line px-4 py-3">
					<span class="text-xs text-muted">
						{picked.length ? `${picked.length} selected` : 'Pick one or more'}
					</span>
					<Button
						variant="primary"
						size="sm"
						disabled={!picked.length}
						loading={busy}
						onclick={review}
					>
						Add
					</Button>
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
