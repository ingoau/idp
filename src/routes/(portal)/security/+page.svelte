<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { KeyRound, X } from '@lucide/svelte';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Button from '#lib/components/Button.svelte';
	import Doodle from '#lib/components/Doodle.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Section from '#lib/components/portal/Section.svelte';
	import { times } from '#lib/components/portal/time.ts';

	let { data } = $props();
	const t = $derived(times(data.tz));

	const FACTOR: Record<string, string> = {
		passkey: 'passkey',
		totp: 'authenticator app',
		recovery_codes: 'set of recovery codes',
		password: 'password',
		app_password: 'app password'
	};

	let renaming = $state<string | null>(null);
	let newName = $state('');
	let confirming = $state<string | null>(null);
	let gone = $state<Record<string, boolean>>({});
	let backupHidden = $state(false);
	let allDevices = $state(false);

	const nudge = $derived(data.nudge);
	const passkeys = $derived(data.passkeys.filter((p) => !gone[p.id]));

	/** Toast the action's message and refresh; undo optimistic hides on failure. */
	const act =
		(hide?: (fd: FormData) => string): SubmitFunction =>
		({ formData }) => {
			const key = hide?.(formData);
			if (key) gone[key] = true;
			return async ({ result, update }) => {
				if (result.type === 'success') {
					const d = result.data as { done?: string } | undefined;
					if (d?.done) toast(d.done);
				} else {
					if (key) delete gone[key];
					if (result.type === 'failure')
						toast.error((result.data?.error as string) ?? 'That didn’t work. Try again.');
					else if (result.type === 'error') toast.error('That didn’t work. Try again.');
				}
				confirming = null;
				await update();
			};
		};

	async function passkeyApi(body: object) {
		const res = await fetch('/api/passkeys', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const d = await res.json().catch(() => ({}));
		if (res.status === 403 && d.stepup) {
			location.assign(`/signin?return_to=/security&level=mfa`);
			return false;
		}
		if (!res.ok) {
			toast.error(d.message ?? 'That didn’t work. Try again.');
			return false;
		}
		return true;
	}

	async function rename(id: string) {
		const name = newName.trim();
		renaming = null;
		if (!name || name === data.passkeys.find((p) => p.id === id)?.name) return;
		if (await passkeyApi({ action: 'rename', id, name })) await invalidateAll();
	}

	async function removeKey(id: string) {
		confirming = null;
		gone[id] = true;
		if (await passkeyApi({ action: 'remove', id })) {
			toast('Passkey removed');
			await invalidateAll();
		} else delete gone[id];
	}

	function focus(el: HTMLInputElement) {
		el.focus();
		el.select();
	}

	const providerText = (p: (typeof data.passkeys)[number]) =>
		p.synced
			? p.provider
				? `Synced via ${p.provider}`
				: 'Synced passkey'
			: p.provider
				? p.provider
				: p.uv
					? 'On this device only'
					: 'Security key';
	const noticeText = (n: (typeof data.notices)[number]) =>
		n.kind === 'factor.added'
			? `New ${FACTOR[n.data.factor ?? ''] ?? 'sign-in method'} added${n.data.name ? `: ${n.data.name}` : ''}`
			: 'Something changed on your account';
</script>

<svelte:head><title>Security · {data.brand.name}</title></svelte:head>

{#snippet rowAction(label: string, onclick: () => void, danger = false)}
	<button class="text-sm text-muted {danger ? 'hover:text-danger' : 'hover:text-ink'}" {onclick}>
		{label}
	</button>
{/snippet}

{#snippet confirmRemove(id: string, what: string, go: () => void)}
	{#if confirming === id}
		<span class="flex items-center gap-3 text-sm">
			<span class="hidden text-muted sm:inline">Remove {what}?</span>
			<button class="font-semibold text-danger hover:underline" onclick={go}>Remove</button>
			<button class="text-muted hover:text-ink" onclick={() => (confirming = null)}>Keep</button>
		</span>
	{:else}
		{@render rowAction('Remove', () => (confirming = id), true)}
	{/if}
{/snippet}

<div class="max-w-[680px]">
	<h1 class="mb-8 text-[1.9rem] font-bold tracking-tight">Security</h1>

	{#if data.notices.length}
		<div class="idp-card mb-5 px-4 py-3.5">
			<div class="flex items-start gap-3">
				<div class="min-w-0 flex-1">
					{#each data.notices as n, i (n.id)}
						<div class="py-0.5 text-sm">
							{#if i === 0}
								<Mark type="circle" padding={[2, 6]}>
									<span class="text-xs font-bold text-accent">New</span>
								</Mark>
							{:else}
								<!-- One circle for the lot; later rows keep the same indent. -->
								<span class="invisible inline-block text-xs font-bold" aria-hidden="true">New</span>
							{/if}
							<span class="ml-2.5">{noticeText(n)}</span>
							<span class="text-xs text-muted"> · {t.ago(n.at)}</span>
						</div>
					{/each}
					<p class="mt-1.5 text-xs text-muted">
						Wasn’t you? Remove it below, then sign out everywhere else.
					</p>
				</div>
				<form method="POST" action="?/readNotices" use:enhance={act()}>
					<button class="rounded-md p-1 text-faint hover:text-ink" aria-label="Mark as read">
						<X class="size-4" />
					</button>
				</form>
			</div>
		</div>
	{/if}

	{#if nudge}
		<div class="idp-card mb-5 flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center">
			<p class="flex-1 text-sm leading-relaxed text-ink-2">
				{nudge.app ?? 'One of your apps'} needs
				<Mark type="underline">
					<span class="font-semibold text-ink">
						{nudge.level === 'strong' ? 'a passkey with a PIN' : 'a second way to sign in'}
					</span>
				</Mark>.
				{#if nudge.mandatory}Set it up to keep using it.{:else}You can skip this for {nudge.daysLeft}
					more {nudge.daysLeft === 1 ? 'day' : 'days'}.{/if}
			</p>
			<Button
				variant="primary"
				href="/security/passkey{nudge.level === 'strong' ? '?uv=required' : ''}"
			>
				Add passkey
			</Button>
		</div>
	{/if}

	{#if data.backupPrompt && !backupHidden}
		<div
			class="idp-card relative mb-5 flex flex-col items-center px-5 pt-6 pb-5 text-center sm:flex-row sm:gap-5 sm:text-left"
		>
			<Doodle kind="keys" size={72} />
			<div class="mt-3 flex-1 sm:mt-0">
				<h2 class="idp-script text-[1.9rem]">Got a spare?</h2>
				<p class="mt-1 text-sm leading-relaxed text-ink-2">
					If you lose this device, a second passkey or a set of recovery codes gets you back in on
					your own.
				</p>
				<div class="mt-4 flex flex-col gap-2 sm:flex-row">
					<Button variant="primary" size="sm" href="/security/passkey">
						{#snippet icon()}<KeyRound class="size-3.5" />{/snippet}
						Add another passkey
					</Button>
					<Button size="sm" href="/security/recovery">Save recovery codes instead</Button>
				</div>
			</div>
			<form
				method="POST"
				action="?/dismissBackup"
				use:enhance={() => {
					backupHidden = true;
					return async ({ update }) => update();
				}}
				class="absolute top-3 right-3"
			>
				<button
					class="rounded-md p-1 text-faint hover:text-ink"
					aria-label="Skip for now"
					title="Skip for now"
				>
					<X class="size-4" />
				</button>
			</form>
		</div>
	{/if}

	<Section title="Passkeys" id="passkeys">
		{#snippet action()}<Button size="sm" href="/security/passkey">Add passkey</Button>{/snippet}
		<div class="idp-card idp-list">
			{#each passkeys as p (p.id)}
				<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						{#if renaming === p.id}
							<input
								class="idp-input !py-1.5 text-sm"
								bind:value={newName}
								maxlength="60"
								aria-label="Passkey name"
								use:focus
								onkeydown={(e) => {
									if (e.key === 'Enter') rename(p.id);
									if (e.key === 'Escape') renaming = null;
								}}
								onblur={() => rename(p.id)}
							/>
						{:else}
							<div class="truncate text-sm font-semibold">{p.name}</div>
							<div class="text-xs text-muted sm:truncate">
								{providerText(p)} · {p.lastUsedAt && p.lastUsedAt - p.createdAt > 60e3
									? `used ${t.ago(p.lastUsedAt)}`
									: `added ${t.day(p.createdAt)}`}
							</div>
						{/if}
					</div>
					{#if renaming !== p.id}
						<div class="flex shrink-0 items-center gap-4">
							{#if confirming !== p.id}
								{@render rowAction('Rename', () => {
									renaming = p.id;
									newName = p.name;
								})}
							{/if}
							{@render confirmRemove(p.id, 'this passkey', () => removeKey(p.id))}
						</div>
					{/if}
				</div>
			{:else}
				<div class="flex items-center gap-4 px-5 py-5">
					<Doodle kind="key" size={44} />
					<p class="text-sm text-ink-2">
						No passkeys yet. A passkey lets you sign in with your fingerprint, face or device PIN,
						with nothing to type.
					</p>
				</div>
			{/each}
		</div>
	</Section>

	<Section title="Backup methods" id="backup">
		<div class="idp-card idp-list">
			<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
				<div class="min-w-0 flex-1">
					<div class="text-sm font-semibold">Authenticator app</div>
					<div class="text-xs text-muted">
						{data.totp ? `Set up ${t.day(data.totp.createdAt)}` : 'Not set up'}
					</div>
				</div>
				{#if data.totp}
					{#if confirming === 'totp'}
						<form
							method="POST"
							action="?/removeTotp"
							use:enhance={act()}
							class="flex items-center gap-3 text-sm"
						>
							<button class="font-semibold text-danger hover:underline">Remove</button>
							<button
								type="button"
								class="text-muted hover:text-ink"
								onclick={() => (confirming = null)}
							>
								Keep
							</button>
						</form>
					{:else}
						{@render rowAction('Remove', () => (confirming = 'totp'), true)}
					{/if}
				{:else}
					<Button size="sm" href="/security/totp">Set up</Button>
				{/if}
			</div>
			<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
				<div class="min-w-0 flex-1">
					<div class="text-sm font-semibold">Recovery codes</div>
					<div class="text-xs text-muted">
						{#if data.recovery.total}
							{#if data.recovery.left <= 2}<Mark type="underline">
									{data.recovery.left} of {data.recovery.total} left
								</Mark>{:else}{data.recovery.left} of {data.recovery.total} left{/if}
							· created {t.day(data.recovery.createdAt)}
						{:else}Not set up{/if}
					</div>
				</div>
				{#if data.recovery.total}
					<a href="/security/recovery" class="text-sm text-muted hover:text-ink">Make new codes</a>
				{:else}
					<Button size="sm" href="/security/recovery">Set up</Button>
				{/if}
			</div>
		</div>
	</Section>

	{#if data.password}
		<Section title="Password" id="password">
			<div class="idp-card">
				<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold">Password</div>
						<div class="text-xs text-muted">
							{data.password.set
								? data.password.setAt
									? `Changed ${t.day(data.password.setAt)}`
									: 'Set'
								: 'Not set · passkeys are all you need'}
						</div>
					</div>
					{#if data.password.set}
						<div class="flex items-center gap-4">
							{#if confirming !== 'password'}<a
									href="/security/password"
									class="idp-tap text-sm text-muted hover:text-ink"
								>
									Change
								</a>{/if}
							{#if confirming === 'password'}
								<form
									method="POST"
									action="?/removePassword"
									use:enhance={act()}
									class="flex items-center gap-3 text-sm"
								>
									<span class="hidden text-muted sm:inline">Remove your password?</span>
									<button class="font-semibold text-danger hover:underline">Remove</button>
									<button
										type="button"
										class="text-muted hover:text-ink"
										onclick={() => (confirming = null)}
									>
										Keep
									</button>
								</form>
							{:else if data.passkeys.length}
								{@render rowAction('Remove', () => (confirming = 'password'), true)}
							{/if}
						</div>
					{:else}
						<Button size="sm" href="/security/password">Set a password</Button>
					{/if}
				</div>
			</div>
		</Section>
	{/if}

	{#if data.canMakeAppPasswords || data.appPasswords.length}
		<Section title="App passwords" id="app-passwords">
			{#snippet action()}{#if data.canMakeAppPasswords}<Button
						size="sm"
						href="/security/app-password"
					>
						New app password
					</Button>{/if}{/snippet}
			<div class="idp-card idp-list">
				{#each data.appPasswords.filter((a) => !gone[a.id]) as a (a.id)}
					<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="truncate text-sm font-semibold">{a.name}</div>
							<div class="truncate text-xs text-muted">
								For {a.client} · {a.lastUsedAt
									? `last used ${t.ago(a.lastUsedAt)}`
									: `made ${t.day(a.createdAt)}, not used yet`}
							</div>
						</div>
						<form
							method="POST"
							action="?/revokeAppPassword"
							use:enhance={act((fd) => String(fd.get('id')))}
						>
							<input type="hidden" name="id" value={a.id} />
							<button class="text-sm text-muted hover:text-danger">Revoke</button>
						</form>
					</div>
				{:else}
					<p class="px-4 py-4 text-sm text-muted">
						For apps and devices that can’t use passkeys, like a TV app. Each one only works for one
						app.
					</p>
				{/each}
			</div>
		</Section>
	{/if}

	{#if data.consents.length}
		<Section
			title="Apps you’ve allowed"
			id="allowed"
			note="Removing one means it asks again next time"
		>
			<div class="idp-card idp-list">
				{#each data.consents.filter((x) => !gone[`c:${x.client}`]) as x (x.client)}
					<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
						<AppIcon icon={x.icon} url={x.iconUrl} name={x.name} size={26} />
						<div class="min-w-0 flex-1">
							<div class="truncate text-sm font-semibold">{x.name}</div>
							<div class="truncate text-xs text-muted">
								{x.shares ? `${x.shares} · ` : ''}allowed {t.day(x.at)}
							</div>
						</div>
						<form
							method="POST"
							action="?/removeConsent"
							use:enhance={act((fd) => `c:${fd.get('client')}`)}
						>
							<input type="hidden" name="client" value={x.client} />
							<button class="text-sm text-muted hover:text-ink">Remove</button>
						</form>
					</div>
				{/each}
			</div>
			<p class="mt-2 text-xs text-muted sm:hidden">Removing one means it asks again next time.</p>
		</Section>
	{/if}

	<Section title="Signed-in devices" id="devices">
		{#snippet action()}
			{#if data.sessions.filter((x) => !x.current && !x.revokedAt).length}
				<form method="POST" action="?/signOutOthers" use:enhance={act()}>
					<button class="text-sm text-muted hover:text-ink">Sign out everywhere else</button>
				</form>
			{/if}
		{/snippet}
		<div class="idp-card idp-list">
			{#each allDevices ? data.sessions : data.sessions.slice(0, 5) as x (x.id)}
				<div class="flex min-h-[62px] items-center gap-3 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-sm font-semibold {x.revokedAt ? 'text-muted' : ''}">
							{#if x.revokedAt}<Mark type="strike">{x.device}</Mark>{:else}{x.device}{/if}
						</div>
						<div class="text-xs text-muted">
							{x.current
								? 'This device'
								: x.revokedAt
									? `Signed out ${t.ago(x.revokedAt)}`
									: `Active ${t.ago(x.lastSeenAt)}`}
						</div>
					</div>
					{#if !x.current && !x.revokedAt}
						<form method="POST" action="?/signOut" use:enhance={act()}>
							<input type="hidden" name="id" value={x.id} />
							<button class="idp-tap text-sm text-muted hover:text-ink">Sign out</button>
						</form>
					{/if}
				</div>
			{/each}
			{#if !allDevices && data.sessions.length > 5}
				<button
					class="w-full px-4 py-3 text-left text-sm text-muted hover:text-ink"
					onclick={() => (allDevices = true)}
				>
					Show {data.sessions.length - 5} more
				</button>
			{/if}
		</div>
	</Section>
</div>
