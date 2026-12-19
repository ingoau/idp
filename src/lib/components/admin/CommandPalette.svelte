<!-- Cmd-K: jump to any person, group, app or page, and run actions. Sensitive actions still ask for the passkey check. -->
<script lang="ts">
	import { Command, Dialog } from 'bits-ui';
	import { goto } from '$app/navigation';
	import { Search, ArrowRight, Hash, CornerDownLeft } from '@lucide/svelte';
	import Avatar from '#lib/components/Avatar.svelte';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import { ui, act } from './ui.svelte.ts';

	type Index = {
		people: {
			id: string;
			name: string;
			username: string;
			disabled: boolean;
			invited: boolean;
			needsSetup: boolean;
			hint: string;
		}[];
		groups: { key: string; description: string | null }[];
		apps: {
			key: string;
			name: string;
			kind: string;
			icon: string;
			iconUrl: string | null;
			rotatable: boolean;
		}[];
		requests: { id: string; group: string; name: string; userId: string }[];
	};
	let { index }: { index: Index } = $props();

	const q = $derived(ui.paletteQuery.trim().toLowerCase());
	const kindLabel: Record<string, string> = {
		oidc: 'OIDC',
		'forward-auth': 'Forward auth',
		ldap: 'LDAP',
		bookmark: 'Bookmark'
	};
	const pages = [
		['Overview', '/admin'],
		['People', '/admin/people'],
		['Groups', '/admin/groups'],
		['Apps', '/admin/apps'],
		['Activity', '/admin/activity'],
		['Webhook deliveries', '/admin/activity/webhooks'],
		['Emails', '/admin/activity/email'],
		['Config', '/admin/config'],
		['Your apps', '/']
	];
	const first = (n: string) => n.split(' ')[0];

	// Word-prefix matching: every typed word has to start a word of the item ("sam" finds
	// Sam Lee and @sam, not Mia or Home Assistant). Earlier and fuller matches rank higher.
	const words = (s: string) =>
		s
			.toLowerCase()
			.split(/[\s\-_.@/:,]+/)
			.filter(Boolean);
	function score(text: string, search: string): number {
		const want = words(search);
		if (!want.length) return 1;
		const have = words(text);
		let total = 0;
		for (const w of want) {
			const i = have.findIndex((h) => h.startsWith(w));
			if (i < 0) return 0;
			total += (have[i] === w ? 1 : 0.6) / (1 + i * 0.05);
		}
		return total / want.length;
	}
	const filter = (value: string, search: string, keywords?: string[]) =>
		score([value, ...(keywords ?? [])].join(' '), search);
	const isRef = $derived(/^[0-9a-f]{4}-?[0-9a-f]{4}$/i.test(ui.paletteQuery.trim()));
	// Per-person and per-app actions only appear once you type, so the list stays short.
	const matchedPeople = $derived(
		q.length >= 2
			? index.people.filter((p) => score(`${p.name} ${p.username}`, q) > 0).slice(0, 3)
			: []
	);
	const matchedApps = $derived(
		q.length >= 2
			? index.apps.filter((a) => a.rotatable && score(`${a.name} ${a.key}`, q) > 0).slice(0, 2)
			: []
	);

	function close() {
		ui.palette = false;
		ui.paletteQuery = '';
	}
	function go(href: string) {
		close();
		void goto(href);
	}
	async function run(action: string, fields: Record<string, string>) {
		close();
		await act(action, fields);
	}
	const item =
		'flex cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-2 text-sm data-selected:bg-field/60';
	const heading = 'px-2.5 pt-3 pb-1 text-xs text-muted';
</script>

<Dialog.Root
	bind:open={ui.palette}
	onOpenChange={(o) => {
		if (!o) ui.paletteQuery = '';
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-[12vh] left-1/2 z-50 w-[min(580px,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-[18px] border border-line bg-card shadow-2xl"
		>
			<Dialog.Title class="sr-only">Jump to or run an action</Dialog.Title>
			<Command.Root loop {filter}>
				<div class="flex items-center gap-3 border-b border-line px-4">
					<Search class="size-4 text-muted" />
					<Command.Input
						class="h-14 flex-1 bg-transparent text-base outline-none focus-visible:outline-none"
						placeholder="Jump to a person, group, app or action"
						bind:value={ui.paletteQuery}
					/>
					<kbd>esc</kbd>
				</div>
				<Command.List class="max-h-[min(420px,60vh)] overflow-y-auto p-2" tabindex={-1}>
					<Command.Viewport>
						<Command.Empty class="p-4 text-sm text-muted">Nothing matches.</Command.Empty>
						{#if isRef}
							<Command.Group>
								<Command.GroupHeading class={heading}>Reference code</Command.GroupHeading>
								<Command.GroupItems>
									<Command.Item
										value="ref {ui.paletteQuery}"
										keywords={[ui.paletteQuery]}
										class={item}
										onSelect={() =>
											go(`/admin/activity?q=${encodeURIComponent(ui.paletteQuery.trim())}`)}
									>
										<span class="flex size-6 items-center justify-center rounded-md bg-field">
											<Hash class="size-3.5" />
										</span>
										Look up <span class="font-mono">{ui.paletteQuery.trim().toUpperCase()}</span> in Activity
									</Command.Item>
								</Command.GroupItems>
							</Command.Group>
						{/if}
						<Command.Group>
							<Command.GroupHeading class={heading}>Jump to</Command.GroupHeading>
							<Command.GroupItems>
								{#each index.people as p (p.id)}
									<Command.Item
										value="person {p.name} {p.username}"
										keywords={[p.username]}
										class={item}
										onSelect={() => go(`/admin/people/${p.id}`)}
									>
										<Avatar name={p.name} seed={p.username} size={24} />
										<span class="font-medium {p.disabled ? 'text-muted' : ''}">{p.name}</span>
										<span class="truncate text-xs text-muted">
											@{p.username}{p.hint ? ` · ${p.hint}` : ''}
										</span>
									</Command.Item>
								{/each}
								{#each index.groups as g (g.key)}
									<Command.Item
										value="group {g.key}"
										class={item}
										onSelect={() => go(`/admin/groups/${g.key}`)}
									>
										<span class="flex size-6 items-center justify-center rounded-md bg-field">
											<Hash class="size-3.5" />
										</span>
										<span class="font-medium">{g.key}</span>
										<span class="truncate text-xs text-muted">
											Group{g.description ? ` · ${g.description}` : ''}
										</span>
									</Command.Item>
								{/each}
								{#each index.apps as a (a.key)}
									<Command.Item
										value="app {a.name} {a.key}"
										class={item}
										onSelect={() => go(`/admin/apps/${encodeURIComponent(a.key)}`)}
									>
										<AppIcon icon={a.icon} url={a.iconUrl ?? undefined} name={a.name} size={24} />
										<span class="font-medium">{a.name}</span>
										<span class="text-xs text-muted">App · {kindLabel[a.kind] ?? a.kind}</span>
									</Command.Item>
								{/each}
								{#each pages as [label, href] (href)}
									<Command.Item value="page {label}" class={item} onSelect={() => go(href)}>
										<span
											class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
										>
											<ArrowRight class="size-3.5" />
										</span>
										{label}
									</Command.Item>
								{/each}
							</Command.GroupItems>
						</Command.Group>
						{#if index.requests.length}
							<Command.Group>
								<Command.GroupHeading class={heading}>Requests</Command.GroupHeading>
								<Command.GroupItems>
									{#each index.requests as r (r.id)}
										<Command.Item
											value="approve request {r.name} {r.group}"
											class={item}
											onSelect={() => run('/admin?/approve', { id: r.id, group: r.group })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Approve {first(r.name)} for {r.group}
										</Command.Item>
										<Command.Item
											value="deny request {r.name} {r.group}"
											class={item}
											onSelect={() => run('/admin?/deny', { id: r.id })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Deny {first(r.name)} for {r.group}
										</Command.Item>
									{/each}
								</Command.GroupItems>
							</Command.Group>
						{/if}
						<Command.Group>
							<Command.GroupHeading class={heading}>Actions</Command.GroupHeading>
							<Command.GroupItems>
								{#each matchedPeople as p (p.id)}
									{#if !p.disabled}
										<Command.Item
											value="action setup link {p.name} {p.username}"
											class={item}
											onSelect={() => run('/admin?/setupLink', { user: p.id })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Send {first(p.name)} a setup link {#if p.needsSetup}<span
													class="text-xs text-muted"
												>
													Needs a passkey
												</span>{/if}
										</Command.Item>
										<Command.Item
											value="action sign out everywhere {p.name} {p.username}"
											class={item}
											onSelect={() => run('/admin?/signOutAll', { user: p.id })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Sign {first(p.name)} out everywhere
										</Command.Item>
										<Command.Item
											value="action disable {p.name} {p.username}"
											class={item}
											onSelect={() => run('/admin?/disable', { user: p.id })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Turn off {first(p.name)}’s account
											<span class="text-xs text-muted">Needs a passkey check</span>
										</Command.Item>
									{:else}
										<Command.Item
											value="action enable {p.name} {p.username}"
											class={item}
											onSelect={() => run('/admin?/enable', { user: p.id })}
										>
											<span
												class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
											>
												<ArrowRight class="size-3.5" />
											</span>
											Turn {first(p.name)}’s account back on
										</Command.Item>
									{/if}
								{/each}
								{#each matchedApps as a (a.key)}
									<Command.Item
										value="action rotate secret {a.name} {a.key}"
										class={item}
										onSelect={() => run('/admin?/rotate', { client: a.key })}
									>
										<span
											class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
										>
											<ArrowRight class="size-3.5" />
										</span>
										Rotate {a.name} secret
										<span class="text-xs text-muted">Needs a passkey check</span>
									</Command.Item>
								{/each}
								<Command.Item
									value="action invite someone new person"
									class={item}
									onSelect={() => {
										close();
										ui.invite = true;
									}}
								>
									<span
										class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
									>
										<ArrowRight class="size-3.5" />
									</span>
									<span class="flex-1">Invite someone</span><kbd>n</kbd>
								</Command.Item>
								<Command.Item
									value="action find a reference code activity"
									class={item}
									onSelect={() => go('/admin/activity?focus=1')}
								>
									<span
										class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
									>
										<ArrowRight class="size-3.5" />
									</span>
									Find a reference code <span class="text-xs text-muted">Activity</span>
								</Command.Item>
								<Command.Item
									value="action reload config"
									class={item}
									onSelect={() => run('/admin?/reload', {})}
								>
									<span
										class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
									>
										<ArrowRight class="size-3.5" />
									</span>
									Reload config now
								</Command.Item>
								<Command.Item
									value="action keyboard shortcuts help"
									class={item}
									onSelect={() => {
										close();
										ui.shortcuts = true;
									}}
								>
									<span
										class="flex size-6 items-center justify-center rounded-md bg-field text-muted"
									>
										<ArrowRight class="size-3.5" />
									</span>
									<span class="flex-1">Keyboard shortcuts</span><kbd>?</kbd>
								</Command.Item>
							</Command.GroupItems>
						</Command.Group>
					</Command.Viewport>
				</Command.List>
				<div
					class="hidden items-center gap-4 border-t border-line px-4 py-2.5 text-xs text-muted md:flex"
				>
					<span class="flex items-center gap-1"><kbd>↑</kbd><kbd>↓</kbd> move</span>
					<span class="flex items-center gap-1">
						<kbd><CornerDownLeft class="size-3" /></kbd> open
					</span>
					<span class="flex items-center gap-1"><kbd>g</kbd><kbd>u</kbd> people</span>
					<span class="flex items-center gap-1"><kbd>?</kbd> all shortcuts</span>
				</div>
			</Command.Root>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
