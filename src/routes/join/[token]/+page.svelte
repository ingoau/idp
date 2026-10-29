<script lang="ts">
	import { enhance } from '$app/forms';
	import { KeyRound } from '@lucide/svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import PasswordFields from '#lib/components/wizard/PasswordFields.svelte';
	import Spare from '#lib/components/wizard/Spare.svelte';
	import { postAction } from '#lib/components/wizard/postAction.ts';
	import { appsSentence, expiresText } from '#lib/components/wizard/text.ts';
	import { createPasskey } from '#lib/passkey.ts';
	import type { PageProps } from './$types';

	let { data, form: rawForm }: PageProps = $props();
	const form = $derived(rawForm as Record<string, unknown> | null);

	const RESERVED = ['admin', 'root', 'system', 'idp', 'administrator'];
	let stage = $state<'form' | 'password' | 'spare'>('form');
	let username = $state('');
	let name = $state('');
	let email = $state('');
	let touched = $state(false);
	let busy = $state(false);
	let err = $state<string | null>(null);
	let errField = $state<string | null>(null);
	let pwValid = $state(false);
	let inited = false;
	$effect.pre(() => {
		if (inited || data.view !== 'join') return;
		inited = true;
		if (data.pending) {
			username = data.pending.username;
			name = data.pending.name;
			email = data.pending.email ?? '';
			touched = true;
		}
	});
	$effect.pre(() => {
		if (form?.stage === 'password') stage = 'password';
		if (form?.error) {
			err = form.error as string;
			errField = (form.field as string | null) ?? null;
		}
	});

	const userProblem = $derived.by(() => {
		const u = username.trim();
		if (!u) return null;
		if (!/^[a-z]/.test(u)) return 'Start with a letter';
		if (/[^a-z0-9._-]/.test(u)) return 'Only lowercase letters, digits, . _ and -';
		if (u.length < 2) return 'At least 2 characters';
		if (u.length > 32) return 'At most 32 characters';
		if (RESERVED.includes(u)) return `“${u}” is reserved`;
		return null;
	});
	const ready = $derived(!!username.trim() && !userProblem && !!name.trim());

	function suggest() {
		if (touched) return;
		username = (name.trim().split(/\s+/)[0] ?? '')
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9._-]/g, '')
			.slice(0, 32);
	}

	async function passkey() {
		busy = true;
		err = null;
		errField = null;
		try {
			const r = await postAction<{ error?: string; field?: string }>('create', {
				username,
				name,
				email
			});
			if (!r.ok) {
				err = r.data.error ?? 'That didn’t work. Try again.';
				errField = r.data.field ?? null;
				return;
			}
			await createPasskey({ uv: 'preferred' });
			await postAction('finish');
			stage = 'spare';
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if data.view === 'expired'}
	<AuthShell title="This invite has run out" context={{ kind: 'doodle', doodle: 'hourglass' }}>
		{#snippet lead()}Invite links stop working after a while or once they’re used up. Ask whoever
			sent it for a fresh one.{/snippet}
		<Button href={data.signedIn ? '/' : '/signin'} variant="primary" size="lg" block
			>{data.signedIn ? 'Back to your apps' : 'Sign in'}</Button
		>
	</AuthShell>
{:else if stage === 'spare'}
	<Spare username={username.trim().toLowerCase()} helper={data.inviter} />
{:else}
	{@const apps = appsSentence(data.apps, data.via)}
	<AuthShell
		title={name.trim() ? `G’day, ${name.trim().split(' ')[0]}!` : 'G’day!'}
		context={{ kind: 'doodle', doodle: 'wave' }}
	>
		{#snippet lead()}
			{data.inviter
				? `${data.inviter} invited you to ${data.brand.name}.`
				: `You’re invited to ${data.brand.name}.`}
			{stage === 'password'
				? 'Pick a username and a password.'
				: 'Pick a username, then make a passkey. No password to remember.'}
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
				oninput={suggest}
				autocomplete="name"
				maxlength="80"
				required
				aria-invalid={errField === 'name'}
			/>

			<label class="idp-label mt-4" for="username">Username</label>
			<input
				id="username"
				name="username"
				class="idp-input !py-3 font-mono !text-[0.9rem]"
				bind:value={username}
				oninput={() => (touched = true)}
				autocomplete="username"
				autocapitalize="none"
				spellcheck="false"
				required
				aria-invalid={!!userProblem || errField === 'username'}
			/>
			<p class="idp-hint {userProblem ? '!text-danger' : ''}">
				{userProblem ??
					'2–32 lowercase letters, digits, . _ or -, starting with a letter. Only an admin can change it later.'}
			</p>

			<label class="idp-label mt-4" for="email"
				>Email <span class="font-normal text-muted">(optional)</span></label
			>
			<input
				id="email"
				name="email"
				type="email"
				class="idp-input !py-3"
				bind:value={email}
				autocomplete="email"
				aria-invalid={errField === 'email'}
			/>
			<p class="idp-hint">For resets and notices. Skip it if you like.</p>

			{#if stage === 'password'}
				<div class="mt-5">
					<PasswordFields
						minLength={data.password.minLength}
						checkBreached={data.password.checkBreached}
						breached={!!form?.breached}
						error={errField ? null : err}
						bind:valid={pwValid}
					/>
				</div>
				{#if errField}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
				<Button
					type="submit"
					variant="primary"
					size="lg"
					block
					class="mt-5"
					loading={busy}
					disabled={!ready || !pwValid}>Create account</Button
				>
				<div class="mt-4 text-center text-sm">
					<button type="button" class="idp-link" onclick={() => (stage = 'form')}
						>Use a passkey instead</button
					>
				</div>
			{:else}
				<Button
					variant="primary"
					size="lg"
					block
					class="mt-5"
					loading={busy}
					disabled={!ready}
					onclick={passkey}
				>
					{#snippet icon()}<KeyRound class="size-4" />{/snippet}
					Create passkey
				</Button>
				{#if err}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
				{#if data.passwordAllowed}
					<div class="mt-4 text-center text-sm">
						<button type="button" class="idp-link" onclick={() => (stage = 'password')}
							>Use a password instead</button
						>
					</div>
				{/if}
			{/if}
		</form>
		{#snippet footer()}
			{#if data.signedInAs}You’re signed in as @{data.signedInAs}; this makes a separate account.<br
				/>{/if}
			This invite expires {expiresText(data.expiresIn)}.{#if apps}&nbsp;{apps}{/if}
		{/snippet}
	</AuthShell>
{/if}
