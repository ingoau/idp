<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { tinykeys } from 'tinykeys';
	import { Dialog, DropdownMenu, Switch } from 'bits-ui';
	import { ArrowLeft, ChevronDown, Plus, TriangleAlert, Search } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Button from '#lib/components/Button.svelte';
	import LevelBadge from '#lib/components/LevelBadge.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import ConfirmDialog from '#lib/components/admin/ConfirmDialog.svelte';
	import { act, ago, clock, typing } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	const p = $derived(data.person);
	const first = $derived(p.name.split(' ')[0]);
	// Someone who can already sign in gets a reset link; everyone else a setup link.
	const linkLabel = $derived(data.canSignIn ? 'Send reset link' : 'Send setup link');
	const userId = $derived(p.id);

	// Optimistic membership state: groups hidden (removed / denied) and added.
	let removed = $state<string[]>([]);
	let added = $state<string[]>([]);
	let decided = $state<string[]>([]);
	$effect(() => {
		void data.memberships;
		removed = [];
		added = [];
		decided = [];
	});
	const memberships = $derived([
		...data.memberships.filter((m) => !removed.includes(m.group)),
		...added
			.filter((g) => !data.memberships.some((m) => m.group === g))
			.map((g) => ({
				group: g,
				source: 'manual',
				upstream: null,
				addedAt: Date.now(),
				by: 'you',
				isAdmin: false
			}))
	]);
	const requests = $derived(data.requests.filter((r) => !decided.includes(r.id)));

	const undoable = (list: () => string[], set: (v: string[]) => void, v: string) => () => {
		set([...list(), v]);
		return () => set(list().filter((x) => x !== v));
	};
	const remove = (group: string) =>
		act(
			'/admin?/removeMember',
			{ user: userId, group },
			{
				optimistic: undoable(
					() => removed,
					(v) => (removed = v),
					group
				)
			}
		);
	const decide = (id: string, group: string, approve: boolean) =>
		act(
			approve ? '/admin?/approve' : '/admin?/deny',
			{ id, group },
			{
				optimistic: undoable(
					() => decided,
					(v) => (decided = v),
					id
				)
			}
		);

	// Add to group (key `a`), with the "will need to set up a passkey" warning.
	let addOpen = $state(false);
	let addQ = $state('');
	let raise = $state<{ group: string; level: string } | null>(null);
	const addable = $derived(
		data.allGroups.filter(
			(g) =>
				!memberships.some((m) => m.group === g.key) && (!addQ || g.key.includes(addQ.toLowerCase()))
		)
	);
	async function pick(group: string) {
		const r = await act(
			'/admin?/checkRaise',
			{ user: userId, group },
			{ success: false, invalidate: false }
		);
		if (r.ok && r.data?.raise) raise = { group, level: String(r.data.raise) };
		else await add(group);
	}
	async function add(group: string) {
		addOpen = false;
		raise = null;
		addQ = '';
		await act(
			'/admin?/addMember',
			{ user: userId, group },
			{
				optimistic: undoable(
					() => added,
					(v) => (added = v),
					group
				)
			}
		);
	}

	// Attributes save on change.
	function saveAttr(key: string, value: string | boolean) {
		void act('/admin?/setAttribute', { user: userId, key, value: String(value) });
	}

	// More ▾ actions
	let renameOpen = $state(false);
	let newName = $state('');
	let deleteOpen = $state(false);
	let mfaOpen = $state(false);
	let disableOpen = $state(false);
	let busy = $state(false);
	async function run(action: string, fields: Record<string, string> = {}, after?: () => void) {
		busy = true;
		const r = await act(`/admin?/${action}`, { user: userId, ...fields });
		busy = false;
		if (r.ok) after?.();
		return r;
	}

	onMount(() =>
		tinykeys(window, {
			a: (e) => {
				if (typing(e)) return;
				e.preventDefault();
				addOpen = true;
			},
			y: (e) => {
				if (typing(e) || !requests.length) return;
				e.preventDefault();
				void decide(requests[0].id, requests[0].group, true);
			},
			x: (e) => {
				if (typing(e) || !requests.length) return;
				e.preventDefault();
				void decide(requests[0].id, requests[0].group, false);
			}
		})
	);

	const fmtDate = (at: number) =>
		new Date(at).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			year: at < Date.now() - 300 * 86400e3 ? 'numeric' : undefined
		});
	const viaText = $derived.by(() => {
		const vias = [...new Set(data.apps.flatMap((a) => a.via))];
		return vias.length
			? `Through ${vias.join(', ')}.`
			: data.apps.length
				? 'Open to everyone with an account.'
				: '';
	});
	const item =
		'flex cursor-pointer items-center rounded-[8px] px-3 py-2 text-sm outline-none data-highlighted:bg-field';
	const reach = $derived.by(() => {
		if (!p.capable) return 'Nothing set up yet';
		if (!data.enrol.needed) return `${p.capable} · nothing ${first} can open needs more`;
		return `${p.capable} · ${data.enrol.because ?? 'an app'} needs ${data.enrol.required}`;
	});
</script>

<svelte:head><title>{p.name} · Admin</title></svelte:head>

<a href="/admin/people" class="inline-flex items-center gap-1 text-xs text-muted hover:text-ink">
	<ArrowLeft class="size-3.5" /> People
</a>

<header class="mt-4 flex flex-col gap-4 md:flex-row md:items-center">
	<div class="flex min-w-0 flex-1 items-center gap-4">
		<Avatar name={p.name} src={p.avatar} seed={p.username} size={52} />
		<div class="min-w-0">
			<h1
				class="text-[1.6rem] leading-tight font-bold tracking-tight {p.disabled
					? 'text-muted'
					: ''}"
			>
				{p.name}
			</h1>
			<p class="truncate text-sm text-muted">
				@{p.username}{p.email ? ` · ${p.email}` : ''} · {p.invited
					? `invited ${fmtDate(p.createdAt)}`
					: `joined ${fmtDate(p.createdAt)}`}
			</p>
		</div>
	</div>
	<div class="flex shrink-0 items-center gap-2">
		{#if p.disabled}<Pill tone="danger">Disabled</Pill>{:else if p.invited}<Pill>
				Invited{p.linkSent ? ' · link sent' : ''}
			</Pill>{/if}
		{#if !p.disabled}<Button onclick={() => run('signOutAll')} disabled={!data.sessions}>
				Sign out everywhere
			</Button>{/if}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger
				class="inline-flex h-10 items-center gap-1.5 rounded-[10px] border border-line bg-card px-4 text-sm font-semibold hover:border-faint"
			>
				More <ChevronDown class="size-3.5" />
			</DropdownMenu.Trigger>
			<DropdownMenu.Portal>
				<DropdownMenu.Content
					align="end"
					sideOffset={6}
					class="idp-menu z-50 w-56 rounded-[12px] border border-line bg-card p-1 shadow-xl"
				>
					<DropdownMenu.Item
						class={item}
						onSelect={() => ((newName = p.username), (renameOpen = true))}
					>
						Rename…
					</DropdownMenu.Item>
					{#if !p.disabled}
						<DropdownMenu.Item class={item} onSelect={() => run('setupLink')}>
							{linkLabel}
						</DropdownMenu.Item>
						{#if p.needsSetup}<DropdownMenu.Item
								class={item}
								onSelect={() => run('extendGrace', { days: '7' })}
							>
								Give 7 more days
							</DropdownMenu.Item>{/if}
					{/if}
					<DropdownMenu.Separator class="my-1 h-px bg-line" />
					<DropdownMenu.Item class={item} onSelect={() => (mfaOpen = true)}>
						Reset passkeys and app…
					</DropdownMenu.Item>
					{#if p.disabled}
						<DropdownMenu.Item class={item} onSelect={() => run('enable')}>
							Turn account back on
						</DropdownMenu.Item>
					{:else if !p.self}
						<DropdownMenu.Item class={item} onSelect={() => (disableOpen = true)}>
							Turn account off…
						</DropdownMenu.Item>
					{/if}
					{#if !p.self}<DropdownMenu.Item
							class="{item} text-danger"
							onSelect={() => (deleteOpen = true)}
						>
							Delete…
						</DropdownMenu.Item>{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Portal>
		</DropdownMenu.Root>
	</div>
</header>

{#if data.enrol.needed && !p.disabled && !p.invited}
	<div
		class="mt-5 flex flex-col gap-3 rounded-[14px] border border-line bg-card px-4 py-3 text-sm md:flex-row md:items-center"
	>
		<span class="size-2 shrink-0 rounded-full bg-todo max-md:hidden"></span>
		<span class="flex-1">
			<Mark type="underline">
				<b>
					{first} needs to set up {data.enrol.required === 'strong' ? 'a passkey' : 'a second step'}
				</b>
			</Mark>
			<span class="text-muted">
				for {data.enrol.because ?? 'an app'} · {data.enrol.mandatory
					? 'grace period is over'
					: `${data.enrol.daysLeft} ${data.enrol.daysLeft === 1 ? 'day' : 'days'} left to skip`}
			</span>
		</span>
		<div class="flex gap-2">
			<Button size="sm" onclick={() => run('extendGrace', { days: '7' })}>Give 7 more days</Button>
			<Button size="sm" variant="primary" onclick={() => run('setupLink')}>{linkLabel}</Button>
		</div>
	</div>
{/if}

<div class="mt-7 grid gap-7 md:grid-cols-2 md:gap-5">
	<div class="min-w-0 space-y-7">
		<section>
			<h2 class="idp-section-title">Groups</h2>
			<div class="idp-card idp-list">
				{#each memberships as m (m.group)}
					<div class="flex items-center gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<a href="/admin/groups/{m.group}" class="font-semibold hover:underline">{m.group}</a>
							<div class="text-xs text-muted">
								{#if m.upstream}From {m.upstream}{:else if m.source === 'request'}Asked to join · {fmtDate(
										m.addedAt
									)}{:else if m.by}Added by {m.by.split(' ')[0]} · {fmtDate(m.addedAt)}{:else}Added {fmtDate(
										m.addedAt
									)}{m.source !== 'manual' ? ` · ${m.source}` : ''}{/if}
							</div>
						</div>
						{#if m.isAdmin}<Pill>Admin</Pill>{:else}<Pill>Member</Pill>{/if}
						{#if m.upstream}
							<span class="text-xs text-muted">Managed by {m.upstream}</span>
						{:else}
							<button class="text-sm text-muted hover:text-ink" onclick={() => remove(m.group)}>
								Remove
							</button>
						{/if}
					</div>
				{/each}
				{#each requests as r (r.id)}
					<div class="flex flex-wrap items-center gap-3 bg-tint/30 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="font-semibold">{r.group}</div>
							<div class="text-xs text-muted">Asked to join {ago(r.at).toLowerCase()}</div>
						</div>
						<Button size="sm" onclick={() => decide(r.id, r.group, false)}>Deny</Button>
						<Button size="sm" variant="primary" onclick={() => decide(r.id, r.group, true)}>
							Approve
						</Button>
					</div>
				{/each}
				{#if data.orphaned.length}
					<div class="px-4 py-3 text-xs text-muted">
						Also in {data.orphaned.join(', ')} (removed from config, grants nothing)
					</div>
				{/if}
				<div class="flex items-center gap-3 px-4 py-3">
					<Button size="sm" onclick={() => (addOpen = true)}>
						<Plus class="size-3.5" /> Add to group
					</Button>
					<span class="hidden items-center gap-1.5 text-xs text-muted md:flex">
						or press <kbd>a</kbd>
					</span>
				</div>
			</div>
		</section>

		{#if data.attributes.length}
			<section>
				<div class="flex items-baseline justify-between gap-3">
					<h2 class="idp-section-title">Attributes</h2>
					{#if data.attrFile}<span class="truncate text-xs text-muted">
							Fields come from <code>{data.attrFile}</code>
						</span>{/if}
				</div>
				<div class="idp-card idp-list">
					{#each data.attributes as a (a.key)}
						<div class="flex items-center gap-3 px-4 py-3">
							<div class="min-w-0 flex-1">
								<div class="text-sm font-semibold">{a.label}</div>
								<div class="text-xs text-muted">
									{a.key} · {a.userEditable ? `${first} can edit` : 'admins only'}
								</div>
							</div>
							{#if a.type === 'bool'}
								<Switch.Root
									checked={a.value === true}
									onCheckedChange={(v) => saveAttr(a.key, v)}
									class="inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-line bg-field px-0.5 transition-colors data-[state=checked]:border-ink data-[state=checked]:bg-ink"
									aria-label={a.label}
								>
									<Switch.Thumb
										class="block size-5 rounded-full bg-card shadow transition-[translate] duration-200 ease-[var(--idp-spring)] data-[state=checked]:translate-x-3.5"
									/>
								</Switch.Root>
							{:else if a.type === 'enum'}
								<select
									class="idp-input !w-40 !py-1.5 text-sm"
									value={a.value ?? ''}
									onchange={(e) => saveAttr(a.key, e.currentTarget.value)}
								>
									<option value="">—</option>
									{#each a.values ?? [] as v (v)}<option value={v}>{v}</option>{/each}
								</select>
							{:else}
								<label class="relative w-40">
									<input
										class="idp-input !py-1.5 text-sm {a.unit ? '!pr-10' : ''}"
										type={a.type === 'int' ? 'number' : 'text'}
										value={Array.isArray(a.value) ? a.value.join(', ') : (a.value ?? '')}
										placeholder={a.type === 'list' ? 'a, b, c' : '—'}
										onchange={(e) => saveAttr(a.key, e.currentTarget.value)}
										onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
									/>
									{#if a.unit}<span
											class="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted"
										>
											{a.unit}
										</span>{/if}
								</label>
							{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}
	</div>

	<div class="min-w-0 space-y-7">
		<section>
			<h2 class="idp-section-title">Can open</h2>
			{#if data.apps.length}
				<div class="flex flex-wrap gap-2">
					{#each data.apps as a (a.key)}
						<a
							href="/admin/apps/{encodeURIComponent(a.key)}"
							class="inline-flex h-9 items-center gap-2 rounded-[10px] border border-line bg-card px-2.5 text-sm hover:border-faint"
							title={a.via.length ? `Through ${a.via.join(', ')}` : 'Everyone'}
						>
							<AppIcon icon={a.icon} url={a.iconUrl ?? undefined} name={a.name} size={20} />{a.name}
						</a>
					{/each}
				</div>
				<p class="mt-2 text-xs text-muted">{viaText} Change access in groups, not here.</p>
			{:else}
				<p class="text-sm text-muted">No apps yet. Add {first} to a group that opens something.</p>
			{/if}
		</section>

		<section>
			<h2 class="idp-section-title">Sign-in</h2>
			<div class="idp-card idp-list">
				<div class="flex items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold">Password</div>
						<div class="text-xs text-muted">
							{p.hasPassword
								? `Set ${p.passwordSetAt ? fmtDate(p.passwordSetAt) : ''}${data.totpSince ? ' · with authenticator app' : ' · basic level only'}`
								: 'None'}
						</div>
					</div>
					{#if p.hasPassword && !p.disabled}<button
							class="text-sm text-muted hover:text-ink"
							onclick={() => run('resetLink')}
						>
							Send reset link
						</button>{/if}
				</div>
				<div class="flex items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold">Passkeys</div>
						<div class="truncate text-xs text-muted">
							{data.passkeys.length
								? data.passkeys.map((k) => `${k.name}${k.synced ? ' (synced)' : ''}`).join(', ')
								: 'None yet'}
						</div>
					</div>
					{#if !p.disabled && !p.hasPassword}<button
							class="text-sm text-muted hover:text-ink"
							onclick={() => run('setupLink')}
						>
							{linkLabel}
						</button>{/if}
				</div>
				{#if data.totpSince || data.recoveryTotal}
					<div class="px-4 py-3">
						<div class="text-sm font-semibold">Authenticator app</div>
						<div class="text-xs text-muted">
							{data.totpSince
								? `Since ${fmtDate(data.totpSince)}`
								: 'Not set up'}{data.recoveryTotal
								? ` · ${data.recoveryLeft} of ${data.recoveryTotal} recovery codes left`
								: ''}
						</div>
					</div>
				{/if}
				{#each data.upstreams as u (u.name)}
					<div class="px-4 py-3">
						<div class="text-sm font-semibold">{u.name}</div>
						<div class="text-xs text-muted">
							{u.login ? `@${u.login} · ` : ''}linked {fmtDate(u.at)}
						</div>
					</div>
				{/each}
				<div class="flex items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold">Can reach</div>
						<div class="text-xs text-muted">{reach}</div>
					</div>
					{#if p.capable}<LevelBadge level={p.capable} />{/if}
				</div>
			</div>
		</section>

		<section>
			<div class="flex items-baseline justify-between">
				<h2 class="idp-section-title">Recent</h2>
				<a href="/admin/activity?person={p.id}" class="text-sm text-muted hover:text-ink">All</a>
			</div>
			<div class="idp-card idp-list">
				{#each data.recent as r (r.id)}
					<a
						href="/admin/activity?open={r.id}&person={p.id}"
						class="flex items-center gap-4 px-4 py-3 hover:bg-field/40"
					>
						<span class="w-14 shrink-0 text-xs text-muted">{clock(r.at)}</span>
						<div class="min-w-0">
							<div class="truncate text-sm font-semibold">{r.title}</div>
							{#if r.sub}<div class="truncate text-xs text-muted">{r.sub}</div>{/if}
						</div>
					</a>
				{:else}
					<div class="px-4 py-5 text-sm text-muted">Nothing yet.</div>
				{/each}
			</div>
		</section>
	</div>
</div>

<!-- Add to group -->
<Dialog.Root
	bind:open={addOpen}
	onOpenChange={(o) => {
		if (!o) {
			raise = null;
			addQ = '';
		}
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-[16vh] left-1/2 z-50 w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[18px] border border-line bg-card shadow-2xl"
		>
			{#if raise}
				<div class="p-6">
					<div class="flex size-10 items-center justify-center rounded-full bg-tint text-accent">
						<TriangleAlert class="size-5" />
					</div>
					<Dialog.Title class="mt-3 text-lg font-bold">
						{first} will need to set up {raise.level === 'strong' ? 'a passkey' : 'a second step'}
					</Dialog.Title>
					<Dialog.Description class="mt-1.5 text-sm leading-relaxed text-ink-2">
						{raise.group} opens apps that need <b>{raise.level}</b>. They’ll be asked to set it up
						next time they sign in.
					</Dialog.Description>
					<div class="mt-5 flex justify-end gap-2">
						<Button onclick={() => (raise = null)}>Back</Button>
						<Button variant="primary" onclick={() => add(raise!.group)}>
							Add to {raise.group}
						</Button>
					</div>
				</div>
			{:else}
				<Dialog.Title class="sr-only">Add {first} to a group</Dialog.Title>
				<div class="flex items-center gap-3 border-b border-line px-4">
					<Search class="size-4 text-muted" />
					<input
						class="h-13 flex-1 bg-transparent py-4 text-base outline-none"
						data-dialog-search
						placeholder="Add {first} to…"
						bind:value={addQ}
						onkeydown={(e) => {
							if (e.key === 'Enter' && addable.length) {
								e.preventDefault();
								void pick(addable[0].key);
							}
						}}
					/>
				</div>
				<div class="max-h-[340px] overflow-y-auto p-2">
					{#each addable as g (g.key)}
						<button
							class="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-sm hover:bg-field focus:bg-field focus:outline-none"
							onclick={() => pick(g.key)}
						>
							<span class="font-medium">{g.key}</span>
							{#if g.isAdmin}<Pill tone="warn">admin</Pill>{/if}
							<span class="truncate text-xs text-muted">{g.description ?? ''}</span>
						</button>
					{:else}
						<p class="p-3 text-sm text-muted">
							{addQ ? 'No group matches.' : `${first} is already in every group.`}
						</p>
					{/each}
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<ConfirmDialog
	bind:open={renameOpen}
	title="Rename @{p.username}"
	confirm="Rename"
	{busy}
	disabled={!newName || newName === p.username}
	onconfirm={() => run('rename', { username: newName }, () => (renameOpen = false))}
>
	<label class="idp-label mt-4" for="rename-username">New username</label>
	<input
		id="rename-username"
		class="idp-input font-mono"
		bind:value={newName}
		autocapitalize="off"
		spellcheck="false"
		aria-describedby="rename-username-hint"
	/>
	<p id="rename-username-hint" class="idp-hint">
		2–32 lowercase letters, digits, . _ -, starting with a letter. Apps that use OpenID Connect keep
		working: they know {first} by a fixed ID, not the username.
	</p>
	{#if data.renameWarnings.length}
		<p
			class="mt-3 rounded-[10px] bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
		>
			{data.renameWarnings.join(', ')}
			{data.renameWarnings.length === 1 ? 'keys' : 'key'} on the username and may see {first} as a new
			user.
		</p>
	{/if}
</ConfirmDialog>

<ConfirmDialog
	bind:open={mfaOpen}
	title="Reset {first}’s passkeys and app?"
	body="Removes every passkey, the authenticator app and recovery codes, and signs {first} out everywhere. Send a setup link afterwards so they can add new ones."
	confirm="Reset"
	danger
	{busy}
	onconfirm={() => run('resetMfa', {}, () => (mfaOpen = false))}
/>

<ConfirmDialog
	bind:open={disableOpen}
	title="Turn off {first}’s account?"
	body="{first} is signed out everywhere straight away and can’t sign in until you turn the account back on. Apps that support it are told too."
	confirm="Turn off"
	danger
	{busy}
	onconfirm={() => run('disable', {}, () => (disableOpen = false))}
/>

<ConfirmDialog
	bind:open={deleteOpen}
	title="Delete {p.name}?"
	body="This removes the account, its passkeys, groups and attributes for good. Apps keep whatever they stored about {first}."
	confirm="Delete for good"
	danger
	{busy}
	onconfirm={async () => {
		busy = true;
		const r = await act('/admin?/deleteUser', { user: userId }, { invalidate: false });
		busy = false;
		if (r.ok) {
			deleteOpen = false;
			await goto('/admin/people');
		}
	}}
/>
