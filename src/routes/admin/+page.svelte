<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { TriangleAlert, ShieldAlert } from '@lucide/svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import { act, ago, clock } from '#lib/components/admin/ui.svelte.ts';
	import { listKeys } from '#lib/components/admin/keys.ts';

	let { data } = $props();
	let hidden = $state<string[]>([]);
	let focus = $state(-1);
	const needs = $derived(data.needs.filter((n) => !hidden.includes(n.kind + n.id)));
	const s = $derived(data.stats);
	const sys = $derived(data.system);

	const hide = (key: string) => () => {
		hidden = [...hidden, key];
		return () => (hidden = hidden.filter((h) => h !== key));
	};
	type Need = (typeof data.needs)[number];
	const approve = (n: Need) =>
		act('/admin?/approve', { id: n.id, group: n.group }, { optimistic: hide(n.kind + n.id) });
	const deny = (n: Need) => act('/admin?/deny', { id: n.id }, { optimistic: hide(n.kind + n.id) });
	const extend = (n: Need) =>
		act('/admin?/extendGrace', { user: n.userId, days: 7 }, { optimistic: hide(n.kind + n.id) });
	const setup = (n: Need) =>
		act('/admin?/setupLink', { user: n.userId }, { optimistic: hide(n.kind + n.id) });
	const first = (n?: string) => (n ?? '').split(' ')[0];

	onMount(() =>
		listKeys({
			count: () => needs.length,
			index: () => focus,
			set: (i) => (focus = i),
			open: (i) => {
				const n = needs[i];
				if (n.kind === 'redirect') void goto(`/admin/apps/${n.client}`);
				else if (n.userId) void goto(`/admin/people/${n.userId}`);
			},
			approve: (i) =>
				needs[i].kind === 'request'
					? approve(needs[i])
					: needs[i].kind === 'help'
						? setup(needs[i])
						: undefined,
			deny: (i) =>
				needs[i].kind === 'request'
					? deny(needs[i])
					: needs[i].kind === 'help'
						? extend(needs[i])
						: undefined
		})
	);
	const stat = 'idp-card px-5 py-4';
</script>

<svelte:head><title>Overview · Admin</title></svelte:head>

<div class="flex items-start justify-between gap-4">
	<h1 class="text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Overview</h1>
	<a href="/admin/config" class="mt-3 hidden text-right text-sm text-muted hover:text-ink md:block">
		{data.writable
			? 'Config is writable from here'
			: 'Config is read-only here · edit files in config.d'}
	</a>
</div>

{#if data.untrustedForward}
	<div
		class="mt-5 flex gap-3 rounded-[14px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
	>
		<ShieldAlert class="mt-0.5 size-4 shrink-0" />
		<div>
			<b>Requests are arriving with forwarding headers from an address idp doesn’t trust.</b>
			{#if data.untrustedProxy}
				{data.untrustedProxy.header} came from <code>{data.untrustedProxy.peer}</code>
				({data.untrustedProxy.count} request{data.untrustedProxy.count === 1 ? '' : 's'}), so client
				IPs show as that address. If it’s your reverse proxy, add this to your config:
				<pre
					class="mt-2 overflow-x-auto rounded-lg border border-amber-200 bg-white/70 px-3 py-2 font-mono text-[0.8rem] text-ink dark:border-amber-500/30 dark:bg-black/20">{data
						.untrustedProxy.snippet}</pre>
				{#if data.untrustedProxy.wider}
					<div class="mt-1.5">
						Or trust <code>{data.untrustedProxy.wider.entry}</code>: {data.untrustedProxy.wider
							.why}.
					</div>
				{/if}
				<div class="mt-1.5">
					Behind a tunnel like Cloudflare, set <code>server.client_ip_header</code> instead.
				</div>
			{:else}
				Client IPs may be wrong. Add your reverse proxy’s address to
				<code>server.trusted_proxies</code>, or set
				<code>server.client_ip_header</code> for tunnels like Cloudflare.
			{/if}
		</div>
	</div>
{/if}

<section class="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
	<a href="/admin/people" class="{stat} hover:border-faint">
		<div class="text-sm text-muted">People</div>
		<div class="mt-1 text-[1.7rem] font-bold">{s.people}</div>
		<div class="mt-0.5 text-xs text-muted">
			{s.invited} invited{s.needsSetup ? ` · ${s.needsSetup} need setup` : ', all set up'}
		</div>
	</a>
	<a href="/admin/activity?period=1d" class="{stat} hover:border-faint">
		<div class="text-sm text-muted">Signed in today</div>
		<div class="mt-1 text-[1.7rem] font-bold">{s.signedInToday}</div>
		<div class="mt-0.5 text-xs text-muted">
			across {s.appsToday}
			{s.appsToday === 1 ? 'app' : 'apps'}
		</div>
	</a>
	<a href="/admin/apps" class="{stat} hidden hover:border-faint md:block">
		<div class="text-sm text-muted">Apps</div>
		<div class="mt-1 text-[1.7rem] font-bold">{s.apps}</div>
		<div class="mt-0.5 text-xs text-muted">
			{[
				`${s.oidc} OIDC`,
				s.forwardAuth ? `${s.forwardAuth} forward auth` : '',
				s.ldap ? `${s.ldap} LDAP` : '',
				s.bookmarks ? `${s.bookmarks} ${s.bookmarks === 1 ? 'bookmark' : 'bookmarks'}` : ''
			]
				.filter(Boolean)
				.join(' · ')}
		</div>
	</a>
	<a href="/admin/groups" class="{stat} hidden hover:border-faint md:block">
		<div class="text-sm text-muted">Groups</div>
		<div class="mt-1 text-[1.7rem] font-bold">{s.groups}</div>
		<div class="mt-0.5 text-xs text-muted">
			{s.synced ? `${s.synced} synced from upstream` : 'none synced'}
		</div>
	</a>
</section>

<section class="mt-8">
	<h2 class="idp-section-title flex items-center gap-2">
		Needs you
		{#if needs.length}<Mark type="circle" padding={[3, 5]}>
				<span class="inline-block min-w-4 text-center text-sm font-bold">{needs.length}</span>
			</Mark>{/if}
	</h2>
	{#if needs.length}
		<div
			class="flex flex-col gap-3 md:gap-0 md:divide-y md:divide-line-soft md:overflow-hidden md:rounded-card md:border md:border-line md:bg-card"
		>
			{#each needs as n, i (n.kind + n.id)}
				<div
					data-row={i}
					class="flex flex-col gap-3 rounded-card border border-line bg-card px-4 py-4 md:flex-row md:items-center md:rounded-none md:border-0 md:bg-transparent md:px-5 md:py-3.5 {focus ===
					i
						? 'md:bg-field/60'
						: ''}"
				>
					<div class="flex min-w-0 flex-1 items-start gap-3 md:items-center">
						{#if n.kind === 'redirect'}
							<span class="flex size-8 shrink-0 items-center justify-center text-todo">
								<TriangleAlert class="size-5" />
							</span>
						{:else}
							<Avatar name={n.userName ?? '?'} seed={n.username} size={32} />
						{/if}
						<div class="min-w-0">
							{#if n.kind === 'request'}
								<div class="font-semibold">
									<a href="/admin/people/{n.userId}" class="hover:underline">
										{first(n.userName)} wants to join {n.group}
									</a>
								</div>
								<div class="text-xs text-muted">Asked {ago(n.at)} · {n.detail}</div>
							{:else if n.kind === 'help'}
								<div class="font-semibold">
									<a href="/admin/people/{n.userId}">
										<Mark type="underline">{first(n.userName)} can’t set up a passkey</Mark>
									</a>
								</div>
								<div class="mt-0.5 text-xs text-muted">{n.detail}</div>
							{:else}
								<div class="font-semibold">{n.clientName} tried an address that isn’t allowed</div>
								<div class="text-xs text-muted">{n.detail}</div>
							{/if}
						</div>
					</div>
					<div class="grid shrink-0 grid-cols-2 gap-2 md:flex">
						{#if n.kind === 'request'}
							<Button class="max-md:h-11" onclick={() => deny(n)}>Deny</Button>
							<Button class="max-md:h-11" variant="primary" onclick={() => approve(n)}>
								Approve
							</Button>
						{:else if n.kind === 'help'}
							<Button class="max-md:h-11" onclick={() => extend(n)}>
								<span class="md:hidden">+7 days</span><span class="max-md:hidden">
									Give 7 more days
								</span>
							</Button>
							<Button class="max-md:h-11" variant="primary" onclick={() => setup(n)}>
								<span class="md:hidden">Send link</span><span class="max-md:hidden">
									Send setup link
								</span>
							</Button>
						{:else}
							<Button
								class="col-span-2 max-md:h-11"
								variant="primary"
								href="/admin/apps/{n.client}#redirects"
							>
								Review
							</Button>
						{/if}
					</div>
				</div>
			{/each}
		</div>
		<p class="mt-2 hidden text-xs text-faint md:block">
			<kbd>j</kbd> <kbd>k</kbd> move · <kbd>y</kbd> approve / send link · <kbd>x</kbd> deny / give
			more days · <kbd>Enter</kbd> open
		</p>
	{:else}
		<div class="idp-card px-5 py-6 text-sm text-muted">
			Nothing waiting on you. Requests, people stuck on setup and blocked sign-ins show up here.
		</div>
	{/if}
</section>

<div class="mt-8 grid gap-8 md:grid-cols-2 md:gap-5">
	<section class="min-w-0">
		<h2 class="idp-section-title">System</h2>
		<div class="idp-card idp-list">
			<a href="/admin/config" class="flex items-center gap-3 px-5 py-3.5 hover:bg-field/40">
				<span class="size-2 shrink-0 rounded-full {sys.ok ? 'bg-ok' : 'bg-danger'}"></span>
				<div class="min-w-0 flex-1">
					<div class="font-semibold">{sys.ok ? 'Config loaded' : 'Config change not applied'}</div>
					<div class="text-xs text-muted">
						{#if sys.ok}
							{sys.files}
							{sys.files === 1 ? 'file' : 'files'} in config.d · reloaded {ago(
								sys.at
							).toLowerCase()}{sys.changed.length ? ` after ${sys.changed.join(', ')} changed` : ''}
						{:else}
							{sys.problems}
							{sys.problems === 1 ? 'problem' : 'problems'} · still running the last good config
						{/if}
					</div>
				</div>
				<span class="text-sm text-muted">View config</span>
			</a>
			{#if sys.email}
				{@const t = sys.email.trouble}
				<a
					href="/admin/activity/email"
					class="flex items-center gap-3 px-5 py-3.5 hover:bg-field/40"
				>
					<span class="size-2 shrink-0 rounded-full {t ? 'bg-danger' : 'bg-ok'}"></span>
					<div class="min-w-0 flex-1">
						<div class="font-semibold">
							{#if t?.failed}
								{t.failed}
								{t.failed === 1 ? 'email' : 'emails'} couldn’t be sent
							{:else if t}
								{t.retrying}
								{t.retrying === 1 ? 'email is' : 'emails are'} stuck, still retrying
							{:else}
								Email is sending
							{/if}
						</div>
						<div class="truncate text-xs text-muted">
							{t
								? (t.lastError ?? 'The mail server didn’t accept them')
								: 'Nothing failed in the last day'}
						</div>
					</div>
					<span class="text-sm text-muted">Emails</span>
				</a>
			{/if}
			<div class="flex items-center gap-3 px-5 py-3.5">
				<span class="size-2 shrink-0 rounded-full {sys.newer ? 'bg-todo' : 'bg-faint'}"></span>
				<div class="min-w-0 flex-1">
					<div class="font-semibold">Version {sys.version}</div>
					<div class="text-xs text-muted">
						{#if !sys.updateCheck}Update check is off
						{:else if sys.newer}{sys.latest} is out · checked {ago(sys.checkedAt).toLowerCase()}
						{:else if sys.checkedAt}Up to date · checked {ago(sys.checkedAt).toLowerCase()}
						{:else}Hasn’t checked for updates yet{/if}
					</div>
				</div>
				{#if sys.releaseUrl}<a
						href={sys.releaseUrl}
						class="text-sm text-muted hover:text-ink"
						rel="noreferrer"
						target="_blank"
					>
						Release notes
					</a>{/if}
			</div>
		</div>
	</section>
	<section class="min-w-0">
		<div class="flex items-baseline justify-between">
			<h2 class="idp-section-title">Recent</h2>
			<a href="/admin/activity" class="text-sm text-muted hover:text-ink">All activity</a>
		</div>
		<div class="idp-card idp-list">
			{#each data.recent as a (a.id)}
				<a
					href="/admin/activity?open={a.id}"
					class="flex items-center gap-4 px-5 py-3 hover:bg-field/40"
				>
					<span class="w-12 shrink-0 text-xs text-muted">{clock(a.at)}</span>
					<div class="min-w-0">
						<div class="truncate text-sm font-semibold">{a.title}</div>
						{#if a.sub}<div class="truncate text-xs text-muted">{a.sub}</div>{/if}
					</div>
				</a>
			{:else}
				<div class="px-5 py-6 text-sm text-muted">Nothing yet.</div>
			{/each}
		</div>
	</section>
</div>
