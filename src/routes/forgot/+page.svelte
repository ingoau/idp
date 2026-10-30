<script lang="ts">
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const brand = $derived(data.brand.name);
	let busy = $state(false);
	let now = $state(Date.now());
	let sentAt = $state(Date.now());
	$effect.pre(() => {
		if (form?.sent) sentAt = Date.now();
	});
	const left = $derived(
		form?.sent ? Math.max(0, (form.resendIn as number) - Math.floor((now - sentAt) / 1000)) : 0
	);
	onMount(() => {
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
	const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	const submit = () => {
		busy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
		};
	};
</script>

{#if form?.sent}
	<AuthShell title="Check your email" context={{ kind: 'doodle', doodle: 'envelope' }}>
		{#snippet lead()}If there’s an account for <span class="font-semibold">{form.login}</span>, a
			reset link is on its way. It works for 30 minutes.{/snippet}
		<Button href="/signin" size="lg" block>Back to sign in</Button>
		<div class="mt-4 text-center text-sm text-muted">
			{#if left > 0}
				Didn’t get it? Send again in {fmt(left)}
			{:else}
				<form method="POST" use:enhance={submit} class="inline">
					<input type="hidden" name="login" value={form.login} />
					Didn’t get it?
					<button class="idp-link underline-offset-2 hover:underline" disabled={busy}
						>Send again</button
					>
				</form>
			{/if}
		</div>
		{#snippet footer()}No email set up on your account? Ask whoever runs {brand} for a reset link.{/snippet}
	</AuthShell>
{:else}
	<AuthShell
		title="Forgot your password?"
		context={{ kind: 'chip', label: 'Account', title: 'Forgot password', glyph: 'help' }}
	>
		{#snippet lead()}
			{#if data.email}
				Type your username or email and we’ll send you a link to set a new one.
			{:else}
				Email isn’t set up here, so ask whoever runs {brand} for a reset link. They can make you one in
				a few seconds.
			{/if}
		{/snippet}
		{#if data.email}
			<form method="POST" use:enhance={submit}>
				<label class="idp-label" for="login">Username or email</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="login"
					name="login"
					class="idp-input !py-3"
					value={data.login}
					autocomplete="username"
					autocapitalize="none"
					spellcheck="false"
					required
					autofocus
				/>
				{#if form?.error}<p class="mt-2 text-sm text-danger" role="alert">{form.error}</p>{/if}
				<Button type="submit" variant="primary" size="lg" block class="mt-4" loading={busy}
					>Send reset link</Button
				>
			</form>
		{:else}
			<Button href="/signin" variant="primary" size="lg" block>Back to sign in</Button>
		{/if}
		<div class="mt-4 flex justify-center gap-2 text-sm text-muted">
			{#if data.email}<a class="idp-link" href="/signin">Back to sign in</a><span>·</span>{/if}
			<a class="idp-link" href="/signin">Use a passkey instead</a>
		</div>
		{#snippet footer()}New here? Ask whoever runs {brand} for an invite.{/snippet}
	</AuthShell>
{/if}
