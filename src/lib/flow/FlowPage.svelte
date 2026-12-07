<!-- Every sign-in screen: welcome, password, email code, recovery, wait, step-up, enrolment,
     no access and consent. Forms post to the current URL so they work before JS loads. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { KeyRound, GraduationCap, LogIn } from '@lucide/svelte';
	import GithubIcon from '#lib/components/GithubIcon.svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import Divider from '#lib/components/Divider.svelte';
	import CodeInput from '#lib/components/CodeInput.svelte';
	import Doodle from '#lib/components/Doodle.svelte';
	import SignedInAs from '#lib/components/SignedInAs.svelte';
	import { signInWithPasskey, createPasskey, startAutofill, cancelAutofill } from '#lib/passkey.ts';
	import type { FlowData } from '#lib/server/web/signin.ts';

	let {
		data,
		form
	}: { data: FlowData & { brand: { name: string } }; form: Record<string, unknown> | null } =
		$props();

	const brand = $derived(data.brand.name);
	let busy = $state(false);
	let err = $state<string | null>(null);
	let created = $state<{ id: string; name: string; synced: boolean } | null>(null);
	let passkeyName = $state('');
	let now = $state(Date.now());
	const loadedAt = Date.now();

	const formError = $derived((form?.error as string | undefined) ?? null);
	const waitMs = $derived((form?.waitMs as number | undefined) ?? data.waitMs);
	const waitUntil = $derived(Date.now() + waitMs);
	const stage = $derived(
		formError === 'wait' || (data.stage === 'password' && waitMs > 0)
			? 'wait'
			: ((form?.stage as FlowData['stage'] | undefined) ?? data.stage)
	);
	const remaining = $derived(Math.max(0, waitUntil - now));
	// Said politely to screen readers; only changes when the minute count does.
	const waitSpoken = $derived(
		remaining <= 0
			? 'You can try again now.'
			: remaining < 60e3
				? 'You can try again in under a minute.'
				: `You can try again in ${Math.ceil(remaining / 60e3)} minutes.`
	);
	// Landing on "Hang on a sec": move focus to the heading so it's read out.
	$effect(() => {
		if (stage === 'wait') document.getElementById('auth-title')?.focus();
	});
	const resendLeft = $derived(Math.max(0, data.resendIn - Math.floor((now - loadedAt) / 1000)));

	onMount(() => {
		const t = setInterval(() => (now = Date.now()), 1000);
		if (data.stage === 'start' && !data.passkeysOnly) void startAutofill(() => location.reload());
		return () => {
			clearInterval(t);
			cancelAutofill();
		};
	});

	function fmt(ms: number) {
		const s = Math.ceil(ms / 1000);
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	}

	async function passkey(purpose: 'signin' | 'stepup', uv?: 'required') {
		busy = true;
		err = null;
		try {
			await signInWithPasskey({ purpose, uv });
			await invalidateAll();
			location.reload();
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	async function setUp() {
		busy = true;
		err = null;
		try {
			const r = await createPasskey({
				uv: data.enrol?.required === 'strong' ? 'required' : 'preferred'
			});
			created = r;
			passkeyName = r.name;
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	async function saveName() {
		if (created && passkeyName && passkeyName !== created.name)
			await fetch('/api/passkeys', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'rename', id: created.id, name: passkeyName })
			});
		location.reload();
	}

	const ctx = $derived(
		data.app
			? ({
					kind: 'chip',
					label: data.verb,
					title: data.app.name,
					icon: data.app.icon,
					iconUrl: data.app.iconUrl
				} as const)
			: undefined
	);
	const stepTitle = $derived.by(() => {
		const su = data.stepup;
		if (!su) return '';
		if (su.reason === 'stale' || su.reason === 'reauth')
			return `Still you, ${data.user?.firstName}?`;
		return 'One more step';
	});
	const lastAtText = $derived.by(() => {
		const t = data.stepup?.lastAt;
		if (!t) return '';
		const d = new Date(t);
		const today = new Date().toDateString() === d.toDateString();
		const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		const part =
			d.getHours() < 12 ? 'this morning' : d.getHours() < 18 ? 'this afternoon' : 'this evening';
		return today
			? `${time} ${part}`
			: d.toLocaleString([], { weekday: 'long', hour: 'numeric', minute: '2-digit' });
	});
	const maxAgeText = $derived.by(() => {
		const ms = data.stepup?.maxAge;
		if (!ms) return '';
		const h = ms / 3600e3;
		if (h >= 24) return `${Math.round(h / 24)} days`;
		if (h >= 1) return `${Math.round(h)} hours`;
		return `${Math.round(ms / 60e3)} minutes`;
	});
	/** Form actions keep the query (rd, return_to, level); `?/name` alone would drop it. */
	function act(name: string) {
		const q = new URLSearchParams(page.url.search);
		q.delete('stage');
		const rest = q.toString();
		return `?${rest ? rest + '&' : ''}/${name}`;
	}
	const abortHref = $derived(
		page.url.pathname.startsWith('/interaction/') ? `${page.url.pathname}/abort` : '/'
	);
	const upIcon = (type: string) => (type === 'github' ? GithubIcon : GraduationCap);
</script>

{#snippet footerSignedIn()}
	{#if data.user && page.data.me}<SignedInAs
			username={data.user.username}
			admin={data.isAdmin}
		/>{/if}
{/snippet}

{#snippet footerPending()}
	Signing in as <span class="font-semibold text-ink-2">@{data.user?.username ?? data.login}</span> ·
	<form method="POST" action={act('notyou')} class="inline">
		<button class="idp-link hover:underline">Not you?</button>
	</form>
{/snippet}

{#snippet error(msg: string | null, id?: string)}
	{#if msg}<p {id} class="mt-2 text-sm text-danger" role="alert">{msg}</p>{/if}
{/snippet}

{#if stage === 'start'}
	<AuthShell title="Welcome back" context={ctx}>
		{#snippet lead()}
			{data.passkeysOnly
				? 'Use your passkey to sign in.'
				: 'Use your passkey, or type your username to see your other options.'}
		{/snippet}
		<Button variant="primary" size="lg" block loading={busy} onclick={() => passkey('signin')}>
			{#snippet icon()}<KeyRound class="size-4" />{/snippet}
			Sign in with a passkey
		</Button>
		{@render error(err)}
		{#if !data.passkeysOnly}
			<Divider label="or" />
			<form method="POST" action={act('continue')} use:enhance>
				<label class="idp-label" for="login">Username or email</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="login"
					name="login"
					class="idp-input !py-3"
					placeholder="sam or sam@example.com"
					autocomplete="username webauthn"
					autocapitalize="none"
					spellcheck="false"
					required
					autofocus
				/>
				{@render error(formError)}
				<Button type="submit" size="lg" block class="mt-4">Continue</Button>
			</form>
		{/if}
		{#if data.upstreams.length}
			<Divider label="or use" />
			<div class="grid gap-3 {data.upstreams.length > 1 ? 'grid-cols-2' : ''}">
				{#each data.upstreams as u (u.key)}
					{@const Icon = upIcon(u.type)}
					<Button
						href="/upstream/{u.key}/start?return_to={encodeURIComponent(
							page.url.pathname + page.url.search
						)}"
						size="lg"
						block
					>
						{#snippet icon()}<Icon class="size-4" />{/snippet}
						{u.name}
					</Button>
				{/each}
			</div>
		{/if}
		{#snippet footer()}New here? Ask whoever runs {brand} for an invite.{/snippet}
	</AuthShell>
{:else if stage === 'password'}
	<AuthShell title={data.user ? `Hi again, ${data.user.firstName}` : 'Hi again'} context={ctx}>
		{#snippet lead()}
			{#if data.methods.password || !data.user}Enter your password to keep going.{:else if data.methods.passkey}Use
				your passkey to keep going.{:else}Pick how you’d like to sign in.{/if}
		{/snippet}
		{#if data.methods.password || !data.user}
			<form
				method="POST"
				action={act('password')}
				use:enhance={() => {
					busy = true;
					return async ({ update }) => {
						await update();
						busy = false;
					};
				}}
			>
				<input
					type="text"
					name="username"
					value={data.login}
					autocomplete="username"
					class="hidden"
					readonly
				/>
				<label class="idp-label" for="password">Password</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="password"
					name="password"
					type="password"
					class="idp-input !py-3"
					autocomplete="current-password"
					required
					autofocus
					aria-invalid={!!formError}
				/>
				{@render error(formError)}
				<Button type="submit" variant="primary" size="lg" block class="mt-4" loading={busy}>
					Sign in
				</Button>
			</form>
		{/if}
		{#if data.methods.passkey}
			<Button
				variant={data.methods.password ? 'secondary' : 'primary'}
				size="lg"
				block
				class="mt-3"
				loading={busy && !data.methods.password}
				onclick={() => passkey('signin')}
			>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				Use a passkey
			</Button>
			{@render error(err)}
		{/if}
		{#each data.methods.upstreams as up (up)}
			<Button
				href="/upstream/{up}/start?return_to={encodeURIComponent(
					page.url.pathname + page.url.search
				)}"
				size="lg"
				block
				class="mt-3"
			>
				{#snippet icon()}<LogIn class="size-4" />{/snippet}
				Continue with {data.upstreams.find((x) => x.key === up)?.name ?? up}
			</Button>
		{/each}
		<div class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted">
			{#if data.methods.email}
				<form method="POST" action={act('emailSend')} class="contents">
					<button class="idp-link">Email me a code instead</button>
				</form>
				<span>·</span>
			{/if}
			{#if data.methods.recovery}
				<a class="idp-link" href="?stage=recovery">Use a recovery code</a>
				<span>·</span>
			{/if}
			<a
				class="idp-link"
				href="/forgot{data.login ? `?login=${encodeURIComponent(data.login)}` : ''}"
			>
				Forgot password?
			</a>
		</div>
		{#snippet footer()}{@render footerPending()}{/snippet}
	</AuthShell>
{:else if stage === 'email'}
	<AuthShell title="Check your email" context={ctx}>
		{#snippet lead()}
			We sent a 6-digit code to <span class="font-semibold">
				{data.emailMasked ?? 'your email'}
			</span>. It works for 10 minutes.
		{/snippet}
		<form method="POST" action={act('emailVerify')} use:enhance>
			<CodeInput
				autofocus
				invalid={!!formError}
				label="6-digit code from the email"
				describedby={formError ? 'code-error' : undefined}
				onComplete={() => (document.getElementById('email-submit') as HTMLButtonElement)?.click()}
			/>
			{@render error(formError, 'code-error')}
			<Button id="email-submit" type="submit" variant="primary" size="lg" block class="mt-5">
				Sign in
			</Button>
		</form>
		<div class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted">
			{#if resendLeft > 0}
				<span>Send another in {fmt(resendLeft * 1000)}</span>
			{:else}
				<form method="POST" action={act('emailSend')} class="contents">
					<button class="idp-link">Send another</button>
				</form>
			{/if}
			{#if data.methods.password}<span>·</span><a class="idp-link" href="?">
					Use password instead
				</a>{/if}
		</div>
		{#snippet footer()}{@render footerPending()}{/snippet}
	</AuthShell>
{:else if stage === 'recovery'}
	<AuthShell title="Use a recovery code" context={ctx}>
		{#snippet lead()}Each code works once. You saved them when you set up your account.{/snippet}
		<form method="POST" action={act('recovery')} use:enhance>
			<label class="idp-label" for="rc">Recovery code</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				id="rc"
				name="code"
				class="idp-input !py-3 font-mono tracking-widest uppercase"
				placeholder="7KQ2-M8XA"
				autocomplete="off"
				required
				autofocus
			/>
			{@render error(formError)}
			<Button type="submit" variant="primary" size="lg" block class="mt-4">Continue</Button>
		</form>
		<div class="mt-4 text-center text-sm"><a class="idp-link" href="?">Back</a></div>
		{#snippet footer()}{#if data.user && !page.data.me}{@render footerPending()}{:else}{@render footerSignedIn()}{/if}{/snippet}
	</AuthShell>
{:else if stage === 'wait'}
	<AuthShell title="Hang on a sec" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}
			That’s a few wrong passwords in a row for <span class="font-semibold">
				@{data.user?.username ?? data.login}
			</span>, so we’re slowing things down to keep the account safe.
		{/snippet}
		<p class="sr-only" aria-live="polite">{waitSpoken}</p>
		{#if remaining > 0}
			<Button variant="primary" size="lg" block disabled>
				<span aria-hidden="true">Try again in {fmt(remaining)}</span><span class="sr-only">
					Try again
				</span>
			</Button>
		{:else}
			<Button variant="primary" size="lg" block onclick={() => goto('?', { invalidateAll: true })}>
				Try again
			</Button>
		{/if}
		<div class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted">
			{#if data.methods.email}<form method="POST" action={act('emailSend')} class="contents">
					<button class="idp-link">Email me a code instead</button>
				</form>
				<span>·</span>{/if}
			<a class="idp-link" href="/forgot">Forgot password?</a>
		</div>
		{#snippet footer()}{@render footerPending()}{/snippet}
	</AuthShell>
{:else if stage === 'stepup' && data.stepup}
	{@const su = data.stepup}
	{@const appName = data.app?.name ?? brand}
	{@const codeFirst = su.totp && !su.first}
	{@const pwFirst = su.password && !su.passkey && !codeFirst}
	<AuthShell
		title={stepTitle}
		context={su.reason === 'level'
			? ctx
			: data.app
				? {
						kind: 'pair',
						label: 'Signing in to',
						title: appName,
						icon: data.app.icon,
						iconUrl: data.app.iconUrl,
						user: data.user?.name ?? ''
					}
				: undefined}
	>
		{#snippet lead()}
			{#if su.reason === 'stale' && su.maxAge}
				{appName} asks everyone to confirm it’s them every {maxAgeText}. You last did at {lastAtText}.
			{:else if su.reason === 'reauth' || su.reason === 'stale'}
				{appName} wants you to confirm it’s you before it opens.
			{:else if su.level === 'strong'}
				Your other sign-ins cover your other apps. {appName} wants a passkey that checks it’s really you
				holding it. Codes won’t do here.
			{:else if su.first}
				{appName} needs a fuller sign-in. Start with your password or passkey, then one more step.
			{:else}
				You signed in with just one step. {appName} needs one more thing to be sure it’s you.
			{/if}
		{/snippet}
		{#if su.reason === 'level'}
			<p class="-mt-2 mb-4 text-center text-sm text-ink-2">
				Needs <Mark type="underline">
					{su.level === 'strong' ? 'a passkey with a PIN or fingerprint' : 'a second step'}
				</Mark>
			</p>
		{/if}
		{#if su.passkey}
			<Button
				variant="primary"
				size="lg"
				block
				loading={busy}
				onclick={() => passkey('stepup', su.passkeyUvOnly ? 'required' : undefined)}
			>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				{su.reason === 'level' ? 'Use passkey' : 'Confirm with passkey'}
			</Button>
			{@render error(err)}
		{/if}
		{#if codeFirst}
			<Divider label="or enter a code from your authenticator app" />
			<form method="POST" action={act('totp')} use:enhance>
				<CodeInput
					autofocus={!su.passkey}
					invalid={!!formError}
					onComplete={() => (document.getElementById('totp-submit') as HTMLButtonElement)?.click()}
				/>
				<button id="totp-submit" type="submit" class="sr-only">Continue</button>
				{@render error(formError)}
			</form>
		{:else if pwFirst}
			<form method="POST" action={act('password')} use:enhance>
				<label class="idp-label" for="password">Password</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="password"
					name="password"
					type="password"
					class="idp-input !py-3"
					autocomplete="current-password"
					required
					autofocus
				/>
				{@render error(formError)}
				<Button type="submit" variant="primary" size="lg" block class="mt-4">
					{su.reason === 'level' ? 'Continue' : 'Confirm'}
				</Button>
			</form>
		{/if}
		{#each su.upstreams as up (up)}
			<Button
				href="/upstream/{up}/start?return_to={encodeURIComponent(
					page.url.pathname + page.url.search
				)}"
				size="lg"
				block
				class="mt-3"
			>
				{#snippet icon()}<LogIn class="size-4" />{/snippet}
				Continue with {data.upstreams.find((x) => x.key === up)?.name ?? up}
			</Button>
		{/each}
		<div class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted">
			{#if su.recovery}<a class="idp-link" href="?stage=recovery">Use a recovery code</a><span>
					·
				</span>{/if}
			{#if su.email}<form method="POST" action={act('emailSend')} class="contents">
					<button class="idp-link">Email me a code</button>
				</form>
				<span>·</span>{/if}
			{#if su.password && !pwFirst}
				<a
					class="idp-link"
					href="#pw"
					onclick={(e) => {
						e.preventDefault();
						document.getElementById('pwform')?.classList.toggle('hidden');
					}}
				>
					Use password instead
				</a><span>·</span>
			{/if}
			<a class="idp-link" href="/">Back to your apps</a>
		</div>
		{#if su.password && !pwFirst}
			<form
				id="pwform"
				method="POST"
				action={act('password')}
				class="mt-4 {formError ? '' : 'hidden'}"
				use:enhance
			>
				<input
					id="password"
					name="password"
					type="password"
					class="idp-input !py-3"
					placeholder="Password"
					autocomplete="current-password"
					required
				/>
				{#if !codeFirst}{@render error(formError)}{/if}
				<Button type="submit" size="lg" block class="mt-3">Confirm with password</Button>
			</form>
		{/if}
		{#snippet footer()}{@render footerSignedIn()}{/snippet}
	</AuthShell>
{:else if stage === 'enrol' && data.enrol}
	{@const en = data.enrol}
	{@const appName = data.app?.name ?? 'your apps'}
	{#if created}
		<AuthShell
			title="Passkey made"
			context={{ kind: 'chip', label: 'Setting up', title: 'Security', glyph: 'shield' }}
		>
			{#snippet lead()}Your device saved it. Give it a name so you can tell it apart later.{/snippet}
			<label class="idp-label" for="pkname">Name</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input id="pkname" class="idp-input !py-3" bind:value={passkeyName} autofocus />
			{#if created.synced}<p class="idp-hint">
					It’s synced, so it’s on your other devices too.
				</p>{/if}
			<Button variant="primary" size="lg" block class="mt-4" onclick={saveName}>Save</Button>
			{#snippet footer()}{@render footerSignedIn()}{/snippet}
		</AuthShell>
	{:else}
		<AuthShell
			title={en.mandatory && !en.forTarget
				? 'Time for that passkey'
				: en.forTarget
					? 'One more step'
					: 'Quick one first'}
			context={ctx}
		>
			<div class="-mt-2 mb-1 flex justify-center"><Doodle kind="key" size={70} /></div>
			<p class="mx-auto mb-4 max-w-[400px] text-center text-[0.95rem] leading-relaxed text-ink-2">
				{#if en.forTarget}
					{appName} needs {en.required === 'strong' ? 'a passkey' : 'a second way to sign in'}, and
					you haven’t set one up yet. It takes about a minute.
				{:else if en.mandatory}
					Your admin asks everyone on {brand} to have {en.required === 'strong'
						? 'a passkey'
						: 'a second way to sign in'}, and the time to skip it is up. Set one up and we’ll take
					you straight to {appName}.
				{:else}
					Your admin now asks everyone on {brand} to have {en.required === 'strong'
						? 'a passkey'
						: 'a second way to sign in'}{en.because ? `, because you can open ${en.because}` : ''}.
					It takes about a minute, then we’ll take you straight to {appName}.
				{/if}
			</p>
			<p class="mb-4 text-center text-sm text-ink-2">
				Needs <Mark type="underline">
					{en.required === 'strong' ? 'a passkey' : 'a second step'}
				</Mark>
			</p>
			{#if en.needsMfaFirst}
				<p class="idp-card p-4 text-sm text-ink-2">
					Before you add a new way to sign in, confirm it’s you with the sign-in you already have.
					<a
						class="font-semibold underline-offset-4 hover:underline"
						href="/signin?fresh=1&return_to={encodeURIComponent(
							page.url.pathname + page.url.search
						)}"
					>
						Confirm it’s you
					</a>
				</p>
			{:else}
				<Button variant="primary" size="lg" block loading={busy} onclick={setUp}>
					{#snippet icon()}<KeyRound class="size-4" />{/snippet}
					Set up passkey
				</Button>
				{@render error(err)}
				{#if en.required === 'mfa'}
					<Button
						href="/security/totp?return_to={encodeURIComponent(
							page.url.pathname + page.url.search
						)}"
						size="lg"
						block
						class="mt-3"
					>
						Use an authenticator app instead
					</Button>
				{/if}
			{/if}
			{#if !en.mandatory && !en.forTarget}
				<form method="POST" action={act('skip')} class="mt-3">
					<Button type="submit" size="lg" block>
						Skip for now · {en.daysLeft}
						{en.daysLeft === 1 ? 'day' : 'days'} left
					</Button>
				</form>
			{:else if form?.helpSent}
				<p class="mt-4 text-center text-sm text-ink-2">
					We let your admin know. They can give you more time or send you a setup link.
				</p>
			{:else}
				<form method="POST" action={act('help')} class="mt-3" use:enhance>
					<Button type="submit" size="lg" block>I can’t do this right now</Button>
				</form>
				<p class="mt-3 text-center text-sm text-muted">
					That lets your admin know so they can help
				</p>
			{/if}
			{#snippet footer()}{@render footerSignedIn()}{/snippet}
		</AuthShell>
	{/if}
{:else if stage === 'noaccess'}
	<AuthShell
		title="Not this one"
		context={data.app
			? {
					kind: 'app-doodle',
					icon: data.app.icon,
					iconUrl: data.app.iconUrl,
					title: data.app.name,
					doodle: 'lock'
				}
			: { kind: 'doodle', doodle: 'lock' }}
	>
		{#snippet lead()}
			Your account doesn’t have access to {data.app?.name ?? 'that app'}. If you think it should,
			ask whoever runs {brand}, or ask to join a group that opens it.
		{/snippet}
		<Button href="/" variant="primary" size="lg" block>Back to your apps</Button>
		<Button href="/groups" size="lg" block class="mt-2.5">Ask for access</Button>
		{#snippet footer()}{@render footerSignedIn()}{/snippet}
	</AuthShell>
{:else if stage === 'consent' && data.consent}
	{@const cs = data.consent}
	{@const appName = data.app?.name ?? 'This app'}
	<AuthShell
		title={cs.firstTime ? 'Okay to share this?' : 'Okay to share a bit more?'}
		context={{
			kind: 'pair',
			label: 'Signing in to',
			title: appName,
			icon: data.app?.icon,
			iconUrl: data.app?.iconUrl,
			user: data.user?.name ?? ''
		}}
	>
		{#snippet lead()}
			{#if cs.firstTime}
				It’s your first time signing in to {appName}{#if cs.host}&nbsp;at <code>
						{cs.host}
					</code>{/if}. It will get:
			{:else}
				Since you last signed in, your admin let {appName} read {cs.newItems.length === 1
					? 'one more thing'
					: 'a few more things'}.
			{/if}
		{/snippet}
		<div class="idp-card idp-list text-left">
			{#if cs.firstTime}
				<div class="grid grid-cols-2 gap-4 px-4 py-3">
					<div>
						<div class="text-xs text-muted">Name</div>
						<div class="font-semibold">{cs.name}</div>
					</div>
					<div>
						<div class="text-xs text-muted">Username</div>
						<div class="font-semibold">@{cs.username}</div>
					</div>
				</div>
				{#if cs.email}
					<div class="px-4 py-3">
						<div class="text-xs text-muted">Email</div>
						<div class="font-semibold">{cs.email}</div>
						<div class="text-xs text-muted">{cs.emailVerified ? 'Verified' : 'Not verified'}</div>
					</div>
				{/if}
				{#if cs.groups.length}
					<div class="px-4 py-3">
						<div class="text-xs text-muted">Groups (only ones {appName} uses)</div>
						<div class="font-semibold">{cs.groups.join(', ')}</div>
					</div>
				{/if}
				{#if cs.offline}
					<div class="px-4 py-3">
						<div class="text-xs text-muted">Stay connected</div>
						<div class="font-semibold">Keeps access while you’re away</div>
					</div>
				{/if}
				{#if cs.attributes.length}
					<div class="px-4 py-3">
						<div class="text-xs text-muted">Set by your admins</div>
						{#each cs.attributes as a (a.key)}<div class="font-semibold">
								{a.label}: {a.value}
							</div>{/each}
					</div>
				{/if}
			{:else}
				<div class="px-4 py-3">
					<div class="text-xs text-muted">Already shared</div>
					<div class="font-semibold first-letter:uppercase">{cs.alreadyShared.join(', ')}</div>
				</div>
				{#each cs.newItems as n (n.key)}
					<div class="px-4 py-3">
						<Mark type="circle" padding={[2, 4]}><span class="text-xs text-muted">New</span></Mark>
						<div class="mt-1 font-semibold">{n.label}: {n.value}</div>
						{#if n.key.startsWith('attr:')}<div class="text-xs text-muted">
								Set by your admins
							</div>{/if}
					</div>
				{/each}
			{/if}
		</div>
		<form method="POST" action={act('consent')} class="mt-4">
			{#if cs.firstTime}
				<label class="mb-4 flex items-center gap-3 text-sm text-ink-2">
					<input type="hidden" name="remember" value="off" />
					<input
						type="checkbox"
						name="remember"
						value="on"
						checked
						class="size-5 accent-[var(--idp-ink)]"
					/>
					Don’t ask again unless {appName} wants more
				</label>
			{/if}
			<Button type="submit" variant="primary" size="lg" block>Continue to {appName}</Button>
		</form>
		<div class="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted">
			<a class="idp-link" href={abortHref}>Cancel</a><span>·</span><a
				class="idp-link"
				href="/security#allowed"
			>
				Manage allowed apps
			</a>
		</div>
		{#snippet footer()}{@render footerSignedIn()}{/snippet}
	</AuthShell>
{/if}
