<script lang="ts">
	import { enhance } from '$app/forms';
	import { KeyRound } from '@lucide/svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import Divider from '#lib/components/Divider.svelte';
	import PasswordFields from '#lib/components/wizard/PasswordFields.svelte';
	import Spare from '#lib/components/wizard/Spare.svelte';
	import { postAction } from '#lib/components/wizard/postAction.ts';
	import { appsSentence, expiresText } from '#lib/components/wizard/text.ts';
	import { createPasskey } from '#lib/passkey.ts';
	import type { PageProps } from './$types';

	let { data, form: rawForm }: PageProps = $props();
	const form = $derived(rawForm as Record<string, unknown> | null);

	let stage = $state<'greet' | 'password' | 'spare'>('greet');
	let name = $state('');
	let busy = $state(false);
	let err = $state<string | null>(null);
	let pwValid = $state(false);
	let inited = false;
	$effect.pre(() => {
		if (inited || (data.view !== 'setup' && data.view !== 'reset')) return;
		inited = true;
		name = data.user.name;
		if (form?.stage === 'password') stage = 'password';
	});
	$effect.pre(() => {
		if (form?.stage === 'password') stage = 'password';
	});

	async function passkey() {
		if (data.view !== 'setup' && data.view !== 'reset') return;
		busy = true;
		err = null;
		try {
			const r = await postAction<{ error?: string }>('start', { name });
			if (!r.ok) throw new Error(r.data.error ?? 'That didn’t work. Try again.');
			await createPasskey({ uv: 'preferred' });
			await postAction('finish');
			if (data.view === 'reset') location.href = '/';
			else stage = 'spare';
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if data.view === 'expired'}
	<AuthShell title="This link has run out" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}Setup links work once and only for a while. Ask whoever sent it for a fresh
			one.{/snippet}
		<Button href={data.signedIn ? '/' : '/signin'} variant="primary" size="lg" block>
			{data.signedIn ? 'Back to your apps' : 'Sign in'}
		</Button>
	</AuthShell>
{:else if data.view === 'spare'}
	<Spare username={data.username} helper={data.helper} />
{:else if stage === 'spare'}
	<Spare username={data.user.username} helper={data.inviter} />
{:else if data.view === 'reset' && data.confirm}
	{@const cf = data.confirm}
	<AuthShell
		title="First, is it you?"
		context={{
			kind: 'chip',
			label: 'Getting back in as',
			title: data.user.name,
			glyph: 'initial',
			initial: data.user.name[0]?.toUpperCase()
		}}
	>
		{#snippet lead()}
			A reset link doesn’t replace your second step.
			{#if cf.totp}Enter a code from your authenticator app{#if cf.recovery}, or a recovery code{/if}.{:else if cf.recovery}Enter
				one of your recovery codes.{:else}Sign in with your passkey instead.{/if}
		{/snippet}
		{#if cf.totp || cf.recovery}
			<form
				method="POST"
				action="?/second"
				use:enhance={() => {
					busy = true;
					return async ({ update }) => {
						await update({ reset: false });
						busy = false;
					};
				}}
			>
				<label class="idp-label" for="code">{cf.totp ? 'Code' : 'Recovery code'}</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="code"
					name="code"
					class="idp-input !py-3 font-mono tracking-widest"
					placeholder={cf.totp ? '123456' : '7KQ2-M8XA'}
					autocomplete="one-time-code"
					required
					autofocus
				/>
				{#if form?.error}<p class="mt-2 text-sm text-danger" role="alert">{form.error}</p>{/if}
				<Button type="submit" variant="primary" size="lg" block class="mt-4" loading={busy}>
					Continue
				</Button>
			</form>
		{/if}
		{#if cf.passkey}
			{#if cf.totp || cf.recovery}<Divider label="or" />{/if}
			<Button
				href="/signin"
				variant={cf.totp || cf.recovery ? 'secondary' : 'primary'}
				size="lg"
				block
			>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				Sign in with your passkey
			</Button>
		{/if}
		{#snippet footer()}Lost those too? Ask whoever runs this for help.{/snippet}
	</AuthShell>
{:else if data.view === 'reset'}
	{@const pwOk = data.passwordAllowed}
	<AuthShell
		title={pwOk ? 'Pick a new one' : 'Make a new passkey'}
		context={{
			kind: 'chip',
			label: pwOk ? 'Resetting password for' : 'Getting back in as',
			title: data.user.name,
			glyph: 'initial',
			initial: data.user.name[0]?.toUpperCase()
		}}
	>
		{#snippet lead()}{pwOk
				? 'A long phrase is easier to remember than a short jumble.'
				: 'Your device will save it. No password to remember.'}{/snippet}
		{#if pwOk}
			<form
				method="POST"
				action="?/password"
				use:enhance={() => {
					busy = true;
					return async ({ update }) => {
						await update({ reset: false });
						busy = false;
					};
				}}
			>
				<input
					type="text"
					name="username"
					value={data.user.username}
					autocomplete="username"
					class="hidden"
					readonly
				/>
				<PasswordFields
					minLength={data.password.minLength}
					checkBreached={data.password.checkBreached}
					breached={!!form?.breached}
					error={form?.error as string | undefined}
					autofocus
					bind:valid={pwValid}
				/>
				<Button
					type="submit"
					variant="primary"
					size="lg"
					block
					class="mt-5"
					loading={busy}
					disabled={!pwValid}
				>
					Save and sign in
				</Button>
			</form>
		{/if}
		{#if data.hasPasskey || !pwOk}
			{#if pwOk}<Divider label="or" />{/if}
			<Button
				variant={pwOk ? 'secondary' : 'primary'}
				size="lg"
				block
				loading={busy && !pwOk}
				onclick={passkey}
			>
				{#snippet icon()}<KeyRound class="size-4" />{/snippet}
				{pwOk ? 'Make a new passkey instead' : 'Create passkey'}
			</Button>
			{#if err}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
		{/if}
		{#snippet footer()}This signs you out on your other devices.{/snippet}
	</AuthShell>
{:else}
	{@const apps = appsSentence(data.apps, data.via)}
	<AuthShell
		title={`G’day, ${name.trim().split(' ')[0] || data.user.firstName}!`}
		context={{ kind: 'doodle', doodle: 'wave' }}
	>
		{#snippet lead()}
			{data.inviter
				? `${data.inviter} has set you up on ${data.brand.name}.`
				: `You’ve been set up on ${data.brand.name}.`}
			{stage === 'password'
				? 'Check your name, then pick a password.'
				: 'Check your name, then make a passkey. No password to remember.'}
		{/snippet}
		<form
			method="POST"
			action="?/password"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update({ reset: false });
					busy = false;
				};
			}}
		>
			<label class="idp-label" for="name">Your name</label>
			<input
				id="name"
				name="name"
				class="idp-input !py-3"
				bind:value={name}
				autocomplete="name"
				maxlength="80"
			/>
			<dl class="mt-3 space-y-1.5 text-[0.8rem]">
				<div class="flex justify-between gap-3">
					<dt class="text-muted">Username</dt>
					<dd>
						<span class="font-mono font-semibold">{data.user.username}</span>{#if data.inviter}<span
								class="text-muted"
							>
								&nbsp;· set by {data.inviter}
							</span>{/if}
					</dd>
				</div>
				{#if data.user.email}
					<div class="flex justify-between gap-3">
						<dt class="text-muted">Email</dt>
						<dd class="font-semibold">{data.user.email}</dd>
					</div>
				{/if}
			</dl>
			<input
				type="text"
				name="username"
				value={data.user.username}
				autocomplete="username"
				class="hidden"
				readonly
			/>

			{#if stage === 'password'}
				<div class="mt-5">
					<PasswordFields
						minLength={data.password.minLength}
						checkBreached={data.password.checkBreached}
						breached={!!form?.breached}
						error={form?.error as string | undefined}
						autofocus
						bind:valid={pwValid}
					/>
				</div>
				<Button
					type="submit"
					variant="primary"
					size="lg"
					block
					class="mt-5"
					loading={busy}
					disabled={!pwValid}
				>
					Save and sign in
				</Button>
				<div class="mt-4 text-center text-sm">
					<button type="button" class="idp-link" onclick={() => (stage = 'greet')}>
						Use a passkey instead
					</button>
				</div>
			{:else}
				<Button variant="primary" size="lg" block class="mt-5" loading={busy} onclick={passkey}>
					{#snippet icon()}<KeyRound class="size-4" />{/snippet}
					Create passkey
				</Button>
				{#if err}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
				{#if data.passwordAllowed}
					<div class="mt-4 text-center text-sm">
						<button type="button" class="idp-link" onclick={() => (stage = 'password')}>
							Use a password instead
						</button>
					</div>
				{/if}
			{/if}
		</form>
		{#snippet footer()}
			This link works once and expires {expiresText(data.expiresIn)}.{#if apps}&nbsp;{apps}{/if}
		{/snippet}
	</AuthShell>
{/if}
