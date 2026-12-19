<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft, Copy } from '@lucide/svelte';
	import { Collapsible } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import AppIcon from '#lib/components/AppIcon.svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import SourceRef from '#lib/components/admin/SourceRef.svelte';
	import SudoPill from '#lib/components/admin/SudoPill.svelte';
	import ConfirmDialog from '#lib/components/admin/ConfirmDialog.svelte';
	import ConfigEditor from '#lib/components/admin/config/ConfigEditor.svelte';
	import { act, ago, clock } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	const a = $derived(data.app);
	const cl = $derived(data.client);
	const r = $derived(data.rule);
	const kind: Record<string, string> = {
		oidc: 'OIDC',
		'forward-auth': 'Forward auth',
		ldap: 'LDAP',
		bookmark: 'Bookmark'
	};

	let secret = $state<string | null>(null);
	let env = $state(false);
	let rotateOpen = $state(false);
	let busy = $state(false);
	// Only a different app clears the revealed secret; reloads of the same page's data (after the
	// passkey check, or live refreshes) must not, or it vanishes right after it's shown.
	const appKey = $derived(a.key);
	$effect(() => {
		void appKey;
		secret = null;
		env = false;
	});

	async function copyText(text: string, what = 'Copied') {
		try {
			await navigator.clipboard.writeText(text);
			toast.success(what);
		} catch {
			toast.error('Couldn’t copy. Select it and copy by hand.');
		}
	}
	async function reveal(): Promise<string | null> {
		if (secret) return secret;
		const res = await act(
			'/admin?/reveal',
			{ client: cl!.key },
			{ success: false, invalidate: false }
		);
		if (res.ok && res.data?.secret) secret = String(res.data.secret);
		return secret;
	}
	async function copySecret() {
		const s = await reveal();
		if (s) await copyText(s, 'Secret copied');
	}
	async function rotate() {
		busy = true;
		const res = await act('/admin?/rotate', { client: cl!.key });
		busy = false;
		if (res.ok) {
			rotateOpen = false;
			secret = null;
		}
	}
	async function allow(uri: string) {
		await act('/admin?/allowRedirect', { client: cl!.key, uri });
	}

	const envText = $derived(
		cl
			? `OIDC_ISSUER=${data.issuer}\nOIDC_CLIENT_ID=${cl.id}\nOIDC_CLIENT_SECRET=${secret ?? '<click Show to reveal>'}\nOIDC_SCOPES="${cl.scopes.join(' ')}"`
			: ''
	);
	const setup = $derived.by(() => {
		if (cl?.type === 'oidc') {
			const rows: [string, string][] = [
				['Issuer URL', data.issuer],
				['Discovery', `${data.issuer}/.well-known/openid-configuration`],
				['Client ID', cl.id],
				[
					'Client secret',
					cl.public ? '(none, public client with PKCE)' : (secret ?? '<from Connect>')
				],
				['Scopes', cl.scopes.join(' ')],
				['Redirect URI', cl.redirectUris[0] ?? '—'],
				['Button text', `Sign in with ${data.brand}`]
			];
			return (
				`# ${a.name} → its OpenID Connect / OAuth settings\n` +
				rows.map(([k, v]) => `${k.padEnd(14)}${v}`).join('\n')
			);
		}
		if (cl?.type === 'ldap')
			return [
				`# ${a.name} → LDAP settings`,
				`Server        ldap${data.ldap.ldapsPort ? 's' : ''}://${data.ldap.host}:${data.ldap.ldapsPort ?? data.ldap.port ?? 3890}`,
				`Bind DN       ${cl.ldapDn}`,
				`Bind password ${secret ?? '<from Connect>'}`,
				`Base DN       ${data.ldap.baseDn}`,
				`Users         ou=people,${data.ldap.baseDn}  (uid=<username>)`,
				`Groups        ou=groups,${data.ldap.baseDn}  (memberOf)`
			].join('\n');
		if (r) {
			const idp = new URL(data.issuer);
			return [
				`# Caddy`,
				`${r.host} {`,
				`  forward_auth ${idp.host} {`,
				`    uri /verify`,
				`    copy_headers Remote-User Remote-User-Id Remote-Groups Remote-Email Remote-Name`,
				`  }`,
				`  reverse_proxy <your app>`,
				`}`,
				``,
				`# Traefik: forwardAuth address ${data.issuer}/verify, trustForwardHeader: true`,
				`# nginx: auth_request /verify/nginx (see the proxy guides)`
			].join('\n');
		}
		return '';
	});
	const sudoUntil = $derived((page.data as { sudoUntil?: number }).sudoUntil ?? 0);
	const who = $derived(a.allowed.includes('*') ? 'everyone' : a.allowed.join(', '));
</script>

<svelte:head><title>{a.name} · Admin</title></svelte:head>

<a href="/admin/apps" class="inline-flex items-center gap-1 text-xs text-muted hover:text-ink">
	<ArrowLeft class="size-3.5" /> Apps
</a>
<header class="mt-3 flex flex-col gap-3 md:flex-row md:items-center">
	<div class="flex min-w-0 flex-1 items-center gap-3">
		<AppIcon icon={a.icon} url={a.iconUrl} name={a.name} size={36} />
		<h1 class="truncate text-[1.8rem] font-bold tracking-tight">{a.name}</h1>
		{#if a.changed}<Mark type="circle" padding={[3, 7]}>
				<span class="text-xs font-medium">Changed</span>
			</Mark>{/if}
	</div>
	<div class="flex shrink-0 flex-wrap items-center gap-3">
		<SourceRef source={a.source} />
		<SudoPill until={sudoUntil} />
	</div>
</header>
<p class="mt-1 text-sm text-muted">
	{kind[a.kind]}{a.category ? ` · ${a.category}` : ''} ·
	{#if a.kind === 'bookmark'}
		{a.hidden
			? 'hidden from the launcher'
			: `${a.users} ${a.users === 1 ? 'person sees' : 'people see'} it`}
	{:else}
		{a.users}
		{a.users === 1 ? 'person' : 'people'} can open it{cl?.lastLoginAt
			? ` · last sign-in ${ago(cl.lastLoginAt).toLowerCase()}`
			: ''}
	{/if}
</p>
{#if a.description}<p class="mt-1 text-sm text-ink-2">{a.description}</p>{/if}

<div class="mt-7 grid gap-7 md:grid-cols-2 md:gap-5">
	<div class="min-w-0 space-y-7">
		<section>
			<h2 class="idp-section-title">Connect</h2>
			<div class="idp-card idp-list">
				{#if cl}
					<div class="flex items-center gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">
								{cl.type === 'ldap' ? 'Bind DN' : 'Client ID'}
							</div>
							<div class="text-xs text-muted">
								{cl.type === 'ldap'
									? 'The service account for this app'
									: cl.id === cl.key
										? 'Comes from the key in config'
										: 'Set with client_id'}{cl.previousIds.length
									? ` · also accepts ${cl.previousIds.join(', ')}`
									: ''}
							</div>
						</div>
						<code class="max-w-[50%] truncate text-sm">
							{cl.type === 'ldap' ? cl.ldapDn : cl.id}
						</code>
						<Button size="sm" onclick={() => copyText(cl.type === 'ldap' ? cl.ldapDn! : cl.id)}>
							Copy
						</Button>
					</div>
					<div class="px-4 py-3">
						<div class="flex items-baseline justify-between gap-3">
							<div class="text-sm font-semibold">
								{cl.type === 'ldap' ? 'Bind password' : 'Client secret'}
							</div>
							<div class="text-right text-xs text-muted">
								{#if cl.type === 'ldap'}Derived from your master key
								{:else if cl.public}Public client: no secret, PKCE only
								{:else if cl.secret?.external}Managed externally ({cl.secret.external})
								{:else}Derived from your master key · generation {cl.generation}{/if}
							</div>
						</div>
						{#if !cl.public || cl.type === 'ldap'}
							{#if cl.secret?.external && cl.type !== 'ldap' && cl.secret.external === 'a hash'}
								<p class="mt-2 text-sm text-muted">
									Only a hash is in config, so idp can’t show it.
								</p>
							{:else}
								<div class="mt-2.5">
									<div>
										<div class="flex items-center gap-3 rounded-[10px] bg-field/60 px-3 py-2">
											<code class="min-w-0 flex-1 truncate text-[0.82rem]">
												{secret ?? '••••••••••••••••••••••••••••••••'}
											</code>
											{#if !secret}<button
													class="text-sm text-muted hover:text-ink"
													onclick={reveal}
												>
													Show
												</button>{/if}
											<Button size="sm" onclick={copySecret}>Copy</Button>
										</div>
									</div>
								</div>
								<Collapsible.Root bind:open={env}>
									<div class="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
										{#if cl.type === 'oidc' && !cl.secret?.external}<button
												class="hover:text-ink"
												onclick={() => (rotateOpen = true)}
											>
												Rotate (bumps generation)
											</button>{/if}
										{#if cl.type === 'oidc'}<Collapsible.Trigger class="hover:text-ink">
												{env ? 'Hide env vars' : 'Show as env var'}
											</Collapsible.Trigger>{/if}
										{#if cl.prevValidUntil}<span>
												Generation {cl.prevGeneration} still works until {new Date(
													cl.prevValidUntil
												).toLocaleString(undefined, {
													hour: '2-digit',
													minute: '2-digit',
													day: 'numeric',
													month: 'short'
												})}
											</span>{/if}
									</div>
									<Collapsible.Content class="relative mt-3">
										<pre
											tabindex="0"
											class="overflow-x-auto rounded-[10px] bg-field/60 px-3 py-2.5 text-[0.75rem] leading-relaxed"><code
												>{envText}</code
											></pre>
										<button
											class="absolute top-2 right-2 rounded-md p-1 text-muted hover:bg-card hover:text-ink"
											aria-label="Copy env vars"
											onclick={async () => (await reveal()) && copyText(envText, 'Env vars copied')}
										>
											<Copy class="size-3.5" />
										</button>
									</Collapsible.Content>
								</Collapsible.Root>
							{/if}
						{/if}
					</div>
					{#if cl.type === 'oidc'}
						<div class="flex items-center gap-3 px-4 py-3">
							<div class="min-w-0 flex-1">
								<div class="text-sm font-semibold">Issuer</div>
								<div class="text-xs text-muted">Paste into {a.name}</div>
							</div>
							<code class="max-w-[50%] truncate text-sm">{data.issuer}</code>
							<Button size="sm" onclick={() => copyText(data.issuer)}>Copy</Button>
						</div>
					{/if}
				{:else if r}
					<div class="flex items-center gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">Host</div>
							<div class="text-xs text-muted">Every request is checked at {data.issuer}/verify</div>
						</div>
						<code class="text-sm">{r.host}</code>
					</div>
					<div class="px-4 py-3 text-sm">
						<div class="font-semibold">Headers sent to the app</div>
						<div class="mt-1 font-mono text-xs text-muted">
							Remote-User ({r.userHeader === 'uuid' ? 'UUID' : 'username'}), Remote-User-Id,
							Remote-Groups, Remote-Email, Remote-Name
						</div>
					</div>
					{#if r.paths.length || r.bypass.length}
						<div class="px-4 py-3 text-sm">
							<div class="font-semibold">Path rules</div>
							<ul class="mt-1 space-y-0.5 font-mono text-xs text-muted">
								{#each r.paths as p (p.path)}<li>
										{p.path} → {p.allowedGroups?.join(', ') ?? 'same groups'}{p.level
											? ` · ${p.level}`
											: ''}
									</li>{/each}
								{#each r.bypass as b (b)}<li>{b} → no sign-in</li>{/each}
							</ul>
						</div>
					{/if}
					<div class="px-4 py-3 text-xs text-muted">
						Basic auth with app passwords: {r.basicAuth ? 'on' : 'off'}
					</div>
				{:else if a.kind === 'bookmark'}
					<div class="flex items-center gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">Link</div>
							<div class="text-xs text-muted">
								The tile opens this page. idp doesn’t sign anyone in to it.
							</div>
						</div>
						<a
							href={a.url}
							target="_blank"
							rel="noopener noreferrer"
							class="max-w-[50%] truncate font-mono text-sm hover:underline"
						>
							{a.url}
						</a>
					</div>
				{/if}
			</div>
		</section>

		{#if setup}
			<section>
				<div class="flex items-center justify-between">
					<h2 class="idp-section-title">{r ? 'Proxy setup' : `Setup in ${a.name}`}</h2>
					<Button size="sm" onclick={() => copyText(setup, 'Copied')}>Copy all</Button>
				</div>
				<pre
					tabindex="0"
					class="idp-card overflow-x-auto px-4 py-3.5 text-[0.75rem] leading-relaxed text-ink-2"><code
						>{setup}</code
					></pre>
			</section>
		{/if}
	</div>

	<div class="min-w-0 space-y-7">
		{#if cl?.type === 'oidc'}
			<section id="redirects">
				<h2 class="idp-section-title">Allowed redirects</h2>
				<div class="idp-card idp-list">
					{#each cl.redirectUris as u (u)}
						<div class="px-4 py-3 font-mono text-[0.8rem] break-all">{u}</div>
					{:else}
						<div class="px-4 py-3 text-sm text-muted">
							None. Sign-ins will fail until you add <code>redirect_uris</code>.
						</div>
					{/each}
					{#each data.blocks as b (b.id)}
						<div class="bg-tint/20 px-4 py-3">
							<div class="text-sm font-semibold">
								<Mark type="underline">
									Blocked {b.count}× {b.lastAt > Date.now() - 86400e3
										? 'today'
										: `since ${new Date(b.firstAt).toLocaleDateString()}`}
								</Mark>
							</div>
							<div class="mt-1.5 font-mono text-[0.8rem] break-all">{b.uri}</div>
							{#if b.canAllow}
								<div class="mt-2.5 flex flex-wrap items-center gap-3">
									<Button size="sm" variant="primary" onclick={() => allow(b.uri)}>
										Allow this address
									</Button>
									<button
										class="text-xs text-muted hover:text-ink"
										onclick={() => act('/admin?/dismissRedirect', { id: b.id })}
									>
										Dismiss
									</button>
								</div>
								<p class="mt-2 text-xs text-muted">
									Same site, so it’s safe to add. Needs a passkey check. Ref {b.ref}.
								</p>
							{:else}
								<p class="mt-2 text-xs text-muted">
									{b.sameSite
										? 'Config is read-only, so add it yourself:'
										: 'A different site than the app’s url, so idp won’t add it for you. If it’s really yours:'}
								</p>
								<div class="mt-2 flex items-center gap-2 rounded-[10px] bg-field/60 px-3 py-2">
									<code class="min-w-0 flex-1 truncate text-[0.75rem]">{b.command}</code>
									<button
										class="text-muted hover:text-ink"
										aria-label="Copy command"
										onclick={() => copyText(b.command)}
									>
										<Copy class="size-3.5" />
									</button>
								</div>
								<details class="mt-2 text-xs text-muted">
									<summary class="cursor-pointer hover:text-ink">
										YAML for {b.source ? `${b.source.file}:${b.source.line}` : 'your config'}
									</summary>
									<div class="relative mt-2">
										<pre
											tabindex="0"
											class="overflow-x-auto rounded-[10px] bg-field/60 px-3 py-2 text-[0.72rem]"><code
												>{b.snippet}</code
											></pre>
										<button
											class="absolute top-1.5 right-1.5 p-1 hover:text-ink"
											aria-label="Copy YAML"
											onclick={() => copyText(b.snippet)}
										>
											<Copy class="size-3.5" />
										</button>
									</div>
								</details>
								<button
									class="mt-2 text-xs text-muted hover:text-ink"
									onclick={() => act('/admin?/dismissRedirect', { id: b.id })}
								>
									Dismiss
								</button>
							{/if}
						</div>
					{/each}
				</div>
			</section>
		{/if}

		<section>
			<h2 class="idp-section-title">Access</h2>
			<div class="idp-card idp-list">
				{#if cl}
					<ConfigEditor
						section="clients"
						key={cl.key}
						field="allowed_groups"
						value={a.allowed}
						kind="list"
						options={['*', ...data.groupKeys]}
						writable={data.writable}
						label="Who"
					/>
					<ConfigEditor
						section="clients"
						key={cl.key}
						field="level"
						value={a.level}
						kind="level"
						writable={data.writable}
						label="Level"
					/>
					{#if cl.type === 'oidc'}
						<ConfigEditor
							section="clients"
							key={cl.key}
							field="attributes"
							value={cl.attributes}
							kind="list"
							options={['*', ...data.attributeKeys]}
							writable={data.writable}
							label="Sends"
						/>
						<ConfigEditor
							section="clients"
							key={cl.key}
							field="category"
							value={a.category}
							kind="string"
							options={data.categories}
							writable={data.writable}
							label="Category"
						/>
					{/if}
				{:else}
					<div class="flex items-center justify-between px-4 py-3 sm:px-5">
						<span class="text-sm font-semibold">Who</span><span class="font-mono text-[0.8rem]">
							{who}
						</span>
					</div>
					{#if a.kind === 'bookmark'}
						<p class="px-4 py-3 text-xs text-muted sm:px-5">
							Who sees the tile in their portal. Anyone with the link can still open the page.
							Bookmarks are edited in their file.
						</p>
					{:else}
						<div class="flex items-center justify-between px-4 py-3 sm:px-5">
							<span class="text-sm font-semibold">Level</span><Pill>{a.level}</Pill>
						</div>
						<p class="px-4 py-3 text-xs text-muted sm:px-5">
							Forward-auth rules are edited in their file.
						</p>
					{/if}
				{/if}
			</div>
		</section>

		{#if cl?.type === 'oidc'}
			<section>
				<h2 class="idp-section-title">Details</h2>
				<div class="idp-card idp-list text-sm">
					<div class="flex justify-between gap-3 px-4 py-2.5">
						<span class="text-muted">Scopes</span><span class="font-mono text-[0.8rem]">
							{cl.scopes.join(' ')}
						</span>
					</div>
					<div class="flex justify-between gap-3 px-4 py-2.5">
						<span class="text-muted">Token auth</span><span class="font-mono text-[0.8rem]">
							{cl.tokenAuthMethod}
						</span>
					</div>
					<div class="flex justify-between gap-3 px-4 py-2.5">
						<span class="text-muted">Asks for consent</span><span>{cl.consent ? 'Yes' : 'No'}</span>
					</div>
					<div class="flex justify-between gap-3 px-4 py-2.5">
						<span class="text-muted">Back-channel logout</span><span
							class="truncate font-mono text-[0.8rem]"
						>
							{cl.backchannel ?? 'not supported'}
						</span>
					</div>
					{#if cl.maxAge}<div class="flex justify-between gap-3 px-4 py-2.5">
							<span class="text-muted">Re-check after</span><span>
								{Math.round(cl.maxAge / 3600e3)} hours
							</span>
						</div>{/if}
				</div>
			</section>
		{/if}

		{#if data.recent.length}
			<section>
				<div class="flex items-baseline justify-between">
					<h2 class="idp-section-title">Recent</h2>
					<a href="/admin/activity?app={cl?.key}" class="text-sm text-muted hover:text-ink">All</a>
				</div>
				<div class="idp-card idp-list">
					{#each data.recent as e (e.id)}
						<a
							href="/admin/activity?open={e.id}&app={cl?.key}"
							class="flex items-center gap-4 px-4 py-3 hover:bg-field/40"
						>
							<span class="w-14 shrink-0 text-xs text-muted">{clock(e.at)}</span>
							<div class="min-w-0">
								<div class="truncate text-sm font-semibold">{e.title}</div>
								{#if e.sub}<div class="truncate text-xs text-muted">{e.sub}</div>{/if}
							</div>
						</a>
					{/each}
				</div>
			</section>
		{/if}
	</div>
</div>

<ConfirmDialog
	bind:open={rotateOpen}
	title="Rotate the {a.name} secret?"
	body="A new secret is derived (generation {cl
		? cl.generation + 1
		: ''}). The current one keeps working for 24 hours, so you have time to paste the new one into {a.name}."
	confirm="Rotate"
	{busy}
	onconfirm={rotate}
/>
