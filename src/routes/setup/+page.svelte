<script lang="ts">
	import { signInWithPasskey } from '#lib/passkey.ts';
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { ArrowLeft, Check, FileText, KeyRound, Minus } from '@lucide/svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import WizardShell from '#lib/components/wizard/WizardShell.svelte';
	import { previewHue } from '#lib/components/wizard/palette.ts';
	import { postAction } from '#lib/components/wizard/postAction.ts';
	import { EMAIL_HINT, USERNAME_HINT } from '#lib/components/wizard/text.ts';
	import { createPasskey } from '#lib/passkey.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Check = {
		key: string;
		state: 'ok' | 'warn' | 'off';
		title: string;
		detail: string;
		help?: string;
		code?: string;
	};
	type Status = {
		urlSet: boolean;
		url: string;
		files: number;
		clients: { key: string; id: string; name: string; url: string | null }[];
		problems: string[];
	};

	const SWATCHES = [85, 25, 145, 195, 240, 320];

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied');
		} catch {
			toast.error('Couldn’t copy. Select it and copy by hand.');
		}
	}

	async function status(): Promise<Status | null> {
		const r = await fetch('/setup/status', { cache: 'no-store' }).catch(() => null);
		return r?.ok ? r.json() : null;
	}

	function poll(fn: () => Promise<boolean>, ms = 1500) {
		let stop = false;
		const tick = async () => {
			if (stop) return;
			if (await fn().catch(() => false)) return;
			setTimeout(tick, ms);
		};
		void tick();
		return () => (stop = true);
	}

	// Welcome ---------------------------------------------------------------------------
	const w = $derived(data.view === 'wizard' && data.step === 'welcome' ? data.welcome : null);
	let name = $state('');
	let url = $state('');
	let hue = $state(85);
	let anyHue = $state(false);
	let fileSeen = $state(false);
	let saving = $state(false);
	const inited = { welcome: false, account: false };
	$effect.pre(() => {
		if (!w || inited.welcome) return;
		inited.welcome = true;
		name = w.saved?.name ?? w.name;
		url = w.saved?.url ?? page.url.origin;
		hue = w.saved?.hue ?? w.hue;
		anyHue = !SWATCHES.includes(hue);
	});
	const yaml = $derived(
		`version: 1\nserver:\n  url: ${url.trim().replace(/\/+$/, '') || 'https://id.home.example'}\nbranding:\n  name: ${name.trim() || 'My setup'}\n  hue: ${Math.round(hue)}\n`
	);
	$effect(() => {
		if (w && Number.isFinite(hue)) previewHue(hue);
	});
	$effect(() => {
		if (!w || w.saved || w.canWrite) return;
		return poll(async () => {
			const s = await status();
			fileSeen = !!s?.urlSet;
			return fileSeen;
		});
	});

	// Account ---------------------------------------------------------------------------
	const acc = $derived(data.view === 'wizard' && data.step === 'account' ? data.account : null);
	let username = $state('');
	let fullName = $state('');
	let email = $state('');
	let usernameTouched = $state(false);
	let busy = $state(false);
	let accErr = $state<string | null>(null);
	let accField = $state<string | null>(null);
	let passkeyDone = $state(false);
	$effect.pre(() => {
		if (!acc || inited.account) return;
		inited.account = true;
		username = acc.user?.username ?? '';
		fullName = acc.user?.name ?? '';
		email = acc.user?.email ?? '';
		usernameTouched = !!acc.user;
		passkeyDone = data.view === 'wizard' && data.adminDone;
	});
	/** Why "Create passkey" is greyed out, if it is. */
	const passkeyBlocked = $derived(
		acc?.moveTo
			? `Open the wizard at ${acc.url} first`
			: !fullName.trim()
				? 'Add your name first'
				: !username.trim()
					? 'Pick a username first'
					: null
	);
	function suggestUsername() {
		if (usernameTouched) return;
		username = (fullName.trim().split(/\s+/)[0] ?? '')
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9._-]/g, '')
			.slice(0, 32);
	}
	async function makeAdmin() {
		busy = true;
		accErr = null;
		accField = null;
		try {
			const r = await postAction<{ error?: string; field?: string }>('account', {
				username,
				name: fullName,
				email
			});
			if (!r.ok) {
				accErr = r.data.error ?? 'That didn’t work. Try again.';
				accField = r.data.field ?? null;
				return;
			}
			await createPasskey({ uv: 'required' });
			const f = await postAction<{ error?: string }>('finishAccount');
			if (!f.ok) {
				accErr = f.data.error ?? 'That didn’t work. Try again.';
				return;
			}
			passkeyDone = true;
			await invalidateAll();
		} catch (e) {
			accErr = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	// Checks ----------------------------------------------------------------------------
	let checks = $state<Check[] | null>(null);
	let checking = $state(false);
	async function runChecks() {
		checking = true;
		try {
			const r = await fetch(
				`/setup/checks?now=${Date.now()}&origin=${encodeURIComponent(location.origin)}`,
				{ cache: 'no-store' }
			);
			checks = r.ok ? (await r.json()).checks : [];
		} finally {
			checking = false;
		}
	}
	const warnings = $derived(checks?.filter((c) => c.state === 'warn').length ?? 0);

	// First app -------------------------------------------------------------------------
	const app = $derived(data.view === 'wizard' && data.step === 'app' ? data.app : null);
	let appName = $state('');
	let appUrl = $state('');
	let found = $state<Status['clients'][number] | null>(null);
	let appSaving = $state(false);
	const appKey = $derived(
		appName
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 64)
	);
	const appUrlOk = $derived(/^https?:\/\/[^\s/]+/.test(appUrl.trim()));
	const appBase = $derived(appUrl.trim().replace(/\/+$/, ''));
	const CALLBACKS: Record<string, string[]> = {
		immich: ['/auth/login', '/user-settings', 'app.immich:///oauth-callback'],
		grafana: ['/login/generic_oauth'],
		jellyfin: ['/sso/OID/redirect/idp'],
		nextcloud: ['/apps/user_oidc/code'],
		gitea: ['/user/oauth2/idp/callback'],
		forgejo: ['/user/oauth2/idp/callback'],
		outline: ['/auth/oidc.callback'],
		portainer: ['/'],
		audiobookshelf: ['/auth/openid/callback', '/auth/openid/mobile-redirect'],
		mealie: ['/login'],
		paperless: ['/accounts/oidc/idp/login/callback/'],
		'paperless-ngx': ['/accounts/oidc/idp/login/callback/'],
		proxmox: [''],
		vaultwarden: ['/identity/connect/oidc-signin']
	};
	const known = $derived(!!CALLBACKS[appKey]);
	const redirectUris = $derived(
		(CALLBACKS[appKey] ?? ['/oauth2/callback']).map((p) =>
			p.includes('://') ? p : `${appBase || 'https://app.home.example'}${p}`
		)
	);
	const appYaml = $derived(
		`version: 1\nclients:\n  ${appKey || 'my-app'}:\n    url: ${appBase || 'https://app.home.example'}\n` +
			(redirectUris.length === 1
				? `    redirect_uris: [${redirectUris[0]}]\n`
				: `    redirect_uris:\n${redirectUris.map((u) => `      - ${u}\n`).join('')}`) +
			`    allowed_groups: [${app?.adminGroup ?? 'admins'}]\n`
	);
	$effect(() => {
		if (!app || !appKey) return;
		const key = appKey;
		found = null;
		let stop: () => void = () => {};
		const t = setTimeout(() => {
			stop = poll(async () => {
				const s = await status();
				found = s?.clients.find((c) => c.key === key) ?? null;
				return !!found;
			}, 2000);
		}, 400);
		return () => {
			clearTimeout(t);
			stop();
		};
	});
	async function saveApp() {
		appSaving = true;
		try {
			let r = await postAction<{ error?: string; sudo?: boolean }>('saveApp', {
				name: appName,
				url: appUrl
			});
			// After setup, writing config is a sensitive admin action: confirm with a passkey, retry.
			if (!r.ok && r.data.sudo) {
				try {
					await signInWithPasskey({ purpose: 'sudo', uv: 'required' });
				} catch (e) {
					toast.error((e as Error).message);
					return;
				}
				r = await postAction<{ error?: string; sudo?: boolean }>('saveApp', {
					name: appName,
					url: appUrl
				});
			}
			if (!r.ok) toast.error(r.data.error ?? 'That didn’t work');
		} finally {
			appSaving = false;
		}
	}

	// Done ------------------------------------------------------------------------------
	let howDialog = $state<HTMLDialogElement>();

	$effect(() => {
		if (data.view === 'wizard' && data.step === 'checks' && checks === null && !checking)
			void runChecks();
	});

	const stepKeys = $derived(data.view === 'wizard' ? data.steps.map((s) => s.key) : []);
	function next(step: string) {
		const i = stepKeys.indexOf(step as never);
		return `?step=${stepKeys[i + 1] ?? 'done'}`;
	}
	function prev(step: string) {
		const i = stepKeys.indexOf(step as never);
		return i > 0 ? `?step=${stepKeys[i - 1]}` : null;
	}
	const hoursLeft = $derived(
		data.view === 'wizard' && data.expiresIn
			? Math.max(1, Math.floor(data.expiresIn / 3600e3))
			: null
	);
</script>

{#snippet fileCard(title: string, text: string, footer?: import('svelte').Snippet)}
	<div class="idp-card overflow-hidden">
		<div class="flex items-center justify-between gap-3 border-b border-line-soft px-4 py-2.5">
			<span class="flex items-center gap-1.5 font-mono text-[0.75rem] text-muted">
				<FileText class="size-3.5" />{title}
			</span>
			<Button size="sm" onclick={() => copy(text)}>Copy</Button>
		</div>
		<pre
			tabindex="0"
			class="overflow-x-auto px-4 py-3.5 font-mono text-[0.78rem] leading-[1.65] text-ink-2">{text}</pre>
		{#if footer}<div class="border-t border-line-soft px-4 py-2.5 text-[0.8rem]">
				{@render footer()}
			</div>{/if}
	</div>
{/snippet}

{#snippet waiting(text: string)}
	<span class="flex items-start gap-2 text-ink-2">
		<span class="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-todo"></span>{text}
	</span>
{/snippet}

{#snippet okLine(text: string)}
	<span class="flex items-start gap-2 text-ink-2">
		<Check class="mt-0.5 size-3.5 shrink-0 text-ok" strokeWidth={2.5} />{text}
	</span>
{/snippet}

{#snippet note()}
	{#if hoursLeft}
		Setup link expires in {hoursLeft} h. Nothing is saved until you finish a step.
	{:else}
		The setup link is used up. You’re signed in as @{page.data.me?.username}.
	{/if}
{/snippet}

{#if data.view === 'sorted'}
	<AuthShell title="Already set up" context={{ kind: 'doodle', doodle: 'door' }}>
		{#snippet lead()}{data.brandName} already has an admin, so there’s nothing to set up here. Sign in
			with your passkey instead.{/snippet}
		<Button href={page.data.me ? '/' : '/signin'} variant="primary" size="lg" block>
			{page.data.me ? 'Back to your apps' : 'Sign in'}
		</Button>
		{#snippet footer()}Lost your passkey? Ask whoever runs {data.brandName}.{/snippet}
	</AuthShell>
{:else if data.view === 'expired' || data.view === 'need-link'}
	<AuthShell
		title={data.view === 'expired' ? 'That setup link has expired' : 'Open the setup link'}
		context={{ kind: 'doodle', doodle: 'hourglass' }}
	>
		{#snippet lead()}
			{#if data.view === 'expired'}
				Setup links work once and last 24 hours. Restart idp and it prints a fresh one in its log.
			{:else}
				idp prints a one-time setup link in its log when it starts without an admin.
			{/if}
		{/snippet}
		<div class="idp-card px-4 py-3.5">
			<div class="text-xs text-muted">Find it with</div>
			<code class="text-[0.85rem]">docker logs idp</code>
		</div>
	</AuthShell>
{:else if data.view === 'wizard'}
	{@const step = data.step}
	{#if step === 'welcome' && w}
		<WizardShell
			steps={data.steps}
			current={step}
			title="G’day! Let’s get you set up"
			brand={name.trim() || data.brandName}
			{hue}
			{note}
		>
			{#snippet lead()}A few quick steps. These answers become a normal config file, so you can
				change any of it later.{/snippet}
			{#if w.saved}
				<div class="idp-card idp-list">
					<div class="flex items-start gap-3 px-4 py-3.5">
						<Check class="mt-0.5 size-4 text-ok" strokeWidth={2.5} />
						<div>
							<div class="text-[0.9rem] font-semibold">{w.saved.name} at {w.saved.url}</div>
							<div class="text-[0.75rem] text-muted">
								{data.wrote ? 'Saved in config.d/idp.yaml.' : 'Found in your config.'} Edit the file to
								change it.
							</div>
						</div>
					</div>
				</div>
				<div class="mt-8 flex justify-end">
					<Button href="?step=account" variant="primary" size="lg">Continue</Button>
				</div>
			{:else}
				<form
					method="POST"
					action="?/welcome"
					use:enhance={() => {
						saving = true;
						return async ({ update }) => {
							await update({ reset: false });
							saving = false;
						};
					}}
				>
					<label class="idp-label" for="name">What do you call your setup?</label>
					<input
						id="name"
						name="name"
						class="idp-input"
						bind:value={name}
						placeholder="Wolf Lab"
						required
						maxlength="60"
						aria-invalid={form?.field === 'name'}
					/>
					<p class="idp-hint">Shown at the top of every page.</p>

					<label class="idp-label mt-6" for="url">Public address</label>
					<input
						id="url"
						name="url"
						class="idp-input font-mono !text-[0.9rem]"
						bind:value={url}
						required
						spellcheck="false"
						autocapitalize="none"
						aria-invalid={form?.field === 'url'}
					/>
					<p class="idp-hint">We picked this up from your browser. Apps use it to find idp.</p>

					<div class="idp-label mt-6">Colour</div>
					<div class="flex flex-wrap items-center gap-3">
						{#each SWATCHES as h (h)}
							{@const sel = !anyHue && hue === h}
							<button
								type="button"
								class="size-7 rounded-full transition-transform hover:scale-110 {sel
									? 'ring-2 ring-ink ring-offset-2 ring-offset-page'
									: ''}"
								style="background: oklch(0.86 0.13 {h})"
								aria-label="Hue {h}"
								aria-pressed={sel}
								onclick={() => {
									hue = h;
									anyHue = false;
								}}
							></button>
						{/each}
						{#if anyHue}
							<input
								type="range"
								min="0"
								max="360"
								bind:value={hue}
								class="w-28 accent-[var(--idp-accent)]"
								aria-label="Hue"
							/>
							<input
								type="number"
								min="0"
								max="360"
								bind:value={hue}
								class="idp-input !w-[4.5rem] !px-2 !py-1 text-center text-sm"
								aria-label="Hue number"
							/>
						{:else}
							<button type="button" class="idp-link text-[0.8rem]" onclick={() => (anyHue = true)}>
								or any hue 0–360
							</button>
						{/if}
					</div>
					<input type="hidden" name="hue" value={hue} />

					<div class="mt-7">
						{#snippet welcomeFooter()}
							{#if w.canWrite}
								{@render okLine(
									'config.d is empty and writable, so we’ll save this file when you continue.'
								)}
							{:else if fileSeen}
								{@render okLine('Found it. Your config is loaded.')}
							{:else if !w.writableDir}
								{@render waiting(
									'config.d is mounted read-only. Save this file yourself and we’ll pick it up. Waiting…'
								)}
							{:else}
								{@render waiting(
									'config.d already has files, so add this to one of them (or save it as idp.yaml). Waiting…'
								)}
							{/if}
						{/snippet}
						{@render fileCard(
							'config.d/idp.yaml',
							(w.canWrite ? '# Written by the setup wizard. Edit freely.\n' : '') + yaml,
							welcomeFooter
						)}
					</div>
					{#if form?.error}<p class="mt-3 text-sm text-danger" role="alert">{form.error}</p>{/if}

					<div class="mt-8 flex items-center justify-end gap-3">
						{#if w.canWrite}
							<Button type="submit" variant="primary" size="lg" loading={saving}>Continue</Button>
						{:else}
							{#if !fileSeen}<span class="text-[0.75rem] text-muted">
									Waiting for the file
								</span>{/if}
							<Button
								variant="primary"
								size="lg"
								disabled={!fileSeen}
								onclick={() => goto('?step=account', { invalidateAll: true })}
							>
								Continue
							</Button>
						{/if}
					</div>
				</form>
			{/if}
		</WizardShell>
	{:else if step === 'account' && acc}
		<WizardShell
			steps={data.steps}
			current={step}
			title={acc.found ? 'Looks like you’re sorted' : 'Now, you'}
			brand={data.brandName}
			{note}
		>
			{#snippet lead()}
				{#if acc.found}
					Your config already says who you are and what you run, so we’ll skip those questions. The
					only thing config can’t hold is people, so let’s make you an admin.
				{:else}
					This is the first admin account. People and group memberships live in the database, not
					config, so this part always happens here.
				{/if}
			{/snippet}
			{#if acc.found}
				{@const f = acc.found}
				<div class="idp-card idp-list mb-7">
					<div class="flex items-start gap-3 px-4 py-3">
						<Check class="mt-1 size-3.5 text-ok" strokeWidth={2.5} />
						<div>
							<div class="text-[0.9rem] font-semibold">Found your config</div>
							<div class="text-[0.75rem] text-muted">
								config.d · {f.files}
								{f.files === 1 ? 'file' : 'files'} · {f.name} at {f.url}
							</div>
						</div>
					</div>
					<div class="flex items-start gap-3 px-4 py-3">
						<Check class="mt-1 size-3.5 text-ok" strokeWidth={2.5} />
						<div>
							<div class="text-[0.9rem] font-semibold">
								{f.apps}
								{f.apps === 1 ? 'app' : 'apps'}, {f.groups}
								{f.groups === 1 ? 'group' : 'groups'}{#if f.upstreams.length}, {f.upstreams.join(
										', '
									)} sign-in{/if}
							</div>
							<div class="text-[0.75rem] text-muted">
								Nothing to set up there. Edit the files as usual.
							</div>
						</div>
					</div>
				</div>
			{/if}
			{#if acc.moveTo && !passkeyDone}
				<div class="mb-6 rounded-[12px] bg-tint px-4 py-3 text-[0.85rem] text-ink-2">
					Passkeys belong to an address, and yours is <span class="font-semibold">{acc.url}</span>.
					Open the wizard there to make one.
					<div class="mt-2">
						<a class="font-semibold text-ink underline underline-offset-2" href={acc.moveTo}>
							Continue at {acc.url}
						</a>
					</div>
				</div>
			{/if}
			<div class="grid gap-x-3 sm:grid-cols-2">
				<div>
					<label class="idp-label" for="fullname">Display name</label>
					<input
						id="fullname"
						class="idp-input"
						bind:value={fullName}
						oninput={suggestUsername}
						autocomplete="name"
						readonly={passkeyDone}
						aria-invalid={accField === 'name'}
					/>
				</div>
				<div class="mt-4 sm:mt-0">
					<label class="idp-label" for="username">Username</label>
					<input
						id="username"
						class="idp-input font-mono !text-[0.9rem]"
						bind:value={username}
						oninput={() => (usernameTouched = true)}
						autocapitalize="none"
						spellcheck="false"
						autocomplete="username"
						readonly={passkeyDone}
						aria-invalid={accField === 'username'}
						aria-describedby="username-hint"
					/>
				</div>
			</div>
			<p id="username-hint" class="idp-hint">{USERNAME_HINT}</p>
			<label class="idp-label mt-5" for="email">Email</label>
			<input
				id="email"
				type="email"
				class="idp-input"
				bind:value={email}
				autocomplete="email"
				readonly={passkeyDone}
				aria-invalid={accField === 'email'}
				aria-describedby="email-hint"
			/>
			<p id="email-hint" class="idp-hint">{EMAIL_HINT}</p>

			<div class="idp-card mt-6 flex flex-wrap items-center gap-4 px-4 py-4 sm:flex-nowrap">
				<span
					class="flex size-10 shrink-0 items-center justify-center rounded-full {passkeyDone
						? 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300'
						: 'bg-ink text-page'}"
				>
					{#if passkeyDone}<Check class="size-4" strokeWidth={2.5} />{:else}<KeyRound
							class="size-4"
						/>{/if}
				</span>
				<div class="min-w-0 flex-1 basis-48">
					<div class="text-[0.9rem] font-semibold">
						{passkeyDone ? 'Passkey saved' : 'Admins sign in with a passkey'}
					</div>
					<div class="text-[0.8rem] leading-snug text-ink-2">
						{passkeyDone
							? 'You’re signed in, and you’re the admin. The setup link is used up.'
							: 'Your phone, laptop or a security key. Add a second one later so you can’t get locked out.'}
					</div>
				</div>
				{#if !passkeyDone}
					<div class="flex shrink-0 flex-col items-start gap-1 sm:items-end">
						<Button
							variant="primary"
							loading={busy}
							disabled={!!passkeyBlocked}
							aria-describedby={passkeyBlocked ? 'passkey-why' : undefined}
							onclick={makeAdmin}
						>
							Create passkey
						</Button>
						{#if passkeyBlocked}<span id="passkey-why" class="text-[0.75rem] text-muted">
								{passkeyBlocked}
							</span>{/if}
					</div>
				{/if}
			</div>
			{#if accErr}<p class="mt-3 text-sm text-danger" role="alert">{accErr}</p>{/if}

			<div class="mt-8 flex items-center gap-3">
				{#if prev(step) && !passkeyDone}
					<a href={prev(step)} class="idp-link flex items-center gap-1 text-sm">
						<ArrowLeft class="size-3.5" />Back
					</a>
				{/if}
				<span class="flex-1"></span>
				{#if !passkeyDone}<span class="text-[0.75rem] text-muted">Create a passkey first</span>{/if}
				<Button
					href={passkeyDone ? next(step) : undefined}
					variant="primary"
					size="lg"
					disabled={!passkeyDone}
				>
					Continue
				</Button>
			</div>
		</WizardShell>
	{:else if step === 'checks'}
		<WizardShell
			steps={data.steps}
			current={step}
			title="Checking your plumbing"
			brand={data.brandName}
			{note}
		>
			{#snippet lead()}Most problems with self-hosted sign-in come from the proxy or DNS, so we test
				them now rather than when an app breaks.{/snippet}
			<div class="idp-card idp-list">
				{#if !checks}
					{#each ['Reachable through your proxy', 'HTTPS', 'Your real IP comes through', 'Apps can reach idp from this server', 'Forward auth cookie', 'Clock', 'Email'] as t (t)}
						<div class="flex items-center gap-3 px-4 py-3">
							<span class="size-6 shrink-0 animate-pulse rounded-full bg-field"></span>
							<div>
								<div class="text-[0.9rem] font-semibold text-muted">{t}</div>
								<div class="text-[0.75rem] text-faint">Checking…</div>
							</div>
						</div>
					{/each}
				{:else}
					{#each checks as c (c.key)}
						<div class="px-4 py-3 {checking ? 'opacity-60' : ''}">
							<div class="flex items-start gap-3">
								{#if c.state === 'ok'}
									<span
										class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-ok text-ok"
									>
										<Check class="size-3.5" strokeWidth={2.5} />
									</span>
								{:else if c.state === 'warn'}
									<span
										class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-todo text-[0.8rem] font-bold text-todo"
									>
										!
									</span>
								{:else}
									<span
										class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-faint text-faint"
									>
										<Minus class="size-3" strokeWidth={2.5} />
									</span>
								{/if}
								<div class="min-w-0 flex-1">
									<div class="text-[0.9rem] font-semibold">
										{#if c.state === 'warn'}<Mark type="underline">
												{c.title}
											</Mark>{:else}{c.title}{/if}
									</div>
									<div class="text-[0.75rem] text-muted">{c.detail}</div>
								</div>
							</div>
							{#if c.state === 'warn' && (c.help || c.code)}
								<div
									class="mt-2.5 ml-9 rounded-[10px] bg-amber-50 px-3.5 py-3 text-[0.8rem] leading-relaxed text-ink-2 dark:bg-amber-500/10"
								>
									{#if c.help}<p>{c.help}</p>{/if}
									{#if c.code}
										<div class="mt-2 flex items-start gap-2">
											<pre
												tabindex="0"
												class="min-w-0 flex-1 overflow-x-auto font-mono text-[0.75rem]">{c.code}</pre>
											<button
												type="button"
												class="idp-link shrink-0 text-[0.75rem]"
												onclick={() => copy(c.code!)}
											>
												Copy
											</button>
										</div>
									{/if}
								</div>
							{/if}
						</div>
					{/each}
				{/if}
			</div>
			<div class="mt-8 flex items-center gap-3">
				<a href={prev(step)} class="idp-link flex items-center gap-1 text-sm">
					<ArrowLeft class="size-3.5" />Back
				</a>
				<span class="flex-1"></span>
				<Button size="lg" loading={checking && !!checks} disabled={!checks} onclick={runChecks}>
					Run again
				</Button>
				<Button href={next(step)} variant="primary" size="lg">
					{warnings ? 'Continue anyway' : 'Continue'}
				</Button>
			</div>
		</WizardShell>
	{:else if step === 'app' && app}
		<WizardShell
			steps={data.steps}
			current={step}
			title="Add your first app"
			brand={data.brandName}
			{note}
		>
			{#snippet lead()}Apps live in config files. Type a name and address and we’ll write the
				snippet; we notice the moment the file shows up.{/snippet}
			<div class="grid gap-x-3 sm:grid-cols-[2fr_3fr]">
				<div>
					<label class="idp-label" for="app">App</label>
					<input
						id="app"
						class="idp-input font-mono !text-[0.9rem]"
						bind:value={appName}
						placeholder="immich"
						autocapitalize="none"
						spellcheck="false"
					/>
					<p class="idp-hint">
						{appKey && appKey !== appName.trim() ? `Client ID: ${appKey}` : 'Becomes the client ID'}
					</p>
				</div>
				<div class="mt-4 sm:mt-0">
					<label class="idp-label" for="appurl">Its address</label>
					<input
						id="appurl"
						class="idp-input font-mono !text-[0.9rem]"
						bind:value={appUrl}
						placeholder="https://photos.home.example"
						autocapitalize="none"
						spellcheck="false"
					/>
					{#if appKey && appUrlOk && !known}<p class="idp-hint">
							Check the app’s docs for its exact callback path.
						</p>{/if}
				</div>
			</div>
			<div class="mt-6">
				{#snippet appFooter()}
					{#if found}
						<div class="flex flex-wrap items-center justify-between gap-2">
							{@render okLine(`Found it. ${found.name} is loaded.`)}
							<span class="text-[0.75rem] text-muted">
								Client ID <code>{found.id}</code> · secret on the app page
							</span>
						</div>
					{:else if appKey && appUrlOk}
						<div class="flex flex-wrap items-center justify-between gap-2">
							{@render waiting('Waiting for the file…')}
							{#if app.writable}<Button size="sm" loading={appSaving} onclick={saveApp}>
									Save it for me
								</Button>{/if}
						</div>
					{:else}
						<span class="text-muted">Fill in both fields to get the snippet.</span>
					{/if}
				{/snippet}
				{@render fileCard(
					'Drop this into your config folder, e.g. config.d/apps.yaml',
					appYaml,
					appFooter
				)}
			</div>
			{#if found}
				<div
					class="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--idp-radius)] border border-dashed border-line px-4 py-3.5 text-[0.85rem]"
				>
					<span>Paste the client ID and secret into {found.name}, then try signing in.</span>
					{#if found.url}<Button size="sm" href={found.url} target="_blank" rel="noopener">
							Test sign-in
						</Button>{/if}
				</div>
			{/if}
			<div class="mt-8 flex items-center gap-3">
				<a href={prev(step)} class="idp-link flex items-center gap-1 text-sm">
					<ArrowLeft class="size-3.5" />Back
				</a>
				<span class="flex-1"></span>
				<a href={next(step)} class="idp-link text-[0.8rem]">Skip, I’ll add apps later</a>
				<Button href={found ? next(step) : undefined} disabled={!found} variant="primary" size="lg">
					Continue
				</Button>
			</div>
		</WizardShell>
	{:else if step === 'done' && data.done}
		{@const d = data.done}
		<WizardShell
			steps={data.steps}
			current={step}
			title={d.firstName ? `You’re all set, ${d.firstName}` : 'You’re all set'}
			brand={data.brandName}
			{note}
		>
			{#snippet lead()}{data.brandName} is running. The setup link is dead now; next time just sign in
				with your passkey.{/snippet}
			<div class="flex flex-wrap gap-2">
				<Pill tone="ok">Setup link used up</Pill>
				{#if data.wrote}<Pill>config.d/idp.yaml written</Pill>{/if}
				<Pill>{d.apps} {d.apps === 1 ? 'app' : 'apps'}</Pill>
			</div>
			<h2 class="idp-section-title mt-8">Next up</h2>
			<div class="idp-card idp-list">
				<div class="flex items-center gap-4 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-[0.9rem] font-semibold">Invite people</div>
						<div class="text-[0.75rem] text-muted">
							Send setup links, or import from Authelia, Authentik or a CSV
						</div>
					</div>
					<Button size="sm" href="/admin/people">Invite</Button>
				</div>
				<div class="flex items-center gap-4 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-[0.9rem] font-semibold">Add a backup passkey</div>
						<div class="text-[0.75rem] text-muted">So you can’t get locked out of admin</div>
					</div>
					<Button size="sm" href="/security">Add</Button>
				</div>
				<div class="flex items-center gap-4 px-4 py-3">
					<div class="min-w-0 flex-1">
						<div class="text-[0.9rem] font-semibold">Back up /data</div>
						<div class="text-[0.75rem] text-muted">
							The database and master key both live there. Copy the folder and you’ve got
							everything.
						</div>
					</div>
					<Button size="sm" variant="ghost" onclick={() => howDialog?.showModal()}>How</Button>
				</div>
			</div>
			<div class="mt-8 flex flex-wrap gap-3">
				<Button href="/" variant="primary" size="lg">Go to your apps</Button>
				<Button href="/admin" size="lg">Open admin</Button>
			</div>

			<dialog
				bind:this={howDialog}
				class="idp-card m-auto w-[min(440px,calc(100vw-2rem))] p-6 text-ink backdrop:bg-black/30"
				onclick={(e) => e.target === howDialog && howDialog?.close()}
			>
				<h3 class="idp-script text-[1.9rem]">Backing up idp</h3>
				<p class="mt-3 text-[0.85rem] leading-relaxed text-ink-2">
					Everything lives in <code>{d.dataDir}</code>: the database (<code>idp.db</code>) and the
					master key. Without the key, client secrets change and authenticator codes can’t be read,
					so keep both.
				</p>
				<p class="mt-3 text-[0.85rem] text-ink-2">Take a consistent snapshot while idp runs:</p>
				<pre
					tabindex="0"
					class="mt-2 overflow-x-auto rounded-[10px] bg-field px-3 py-2.5 font-mono text-[0.75rem]">docker exec idp idp backup --out - &gt; idp-backup.tar.gz</pre>
				{#if d.keyOrigin !== 'generated' && d.keyOrigin !== 'data'}
					<p class="mt-3 text-[0.8rem] text-muted">
						Your master key comes from outside /data, so back that up separately.
					</p>
				{/if}
				<div class="mt-5 flex justify-end">
					<Button onclick={() => howDialog?.close()}>Got it</Button>
				</div>
			</dialog>
		</WizardShell>
	{/if}
{/if}
