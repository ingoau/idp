<script lang="ts">
	import { enhance } from '$app/forms';
	import Button from '#lib/components/Button.svelte';
	import CodeInput from '#lib/components/CodeInput.svelte';
	import SetupShell from '#lib/components/portal/SetupShell.svelte';

	let { data, form } = $props();
	let code = $state('');
	let busy = $state(false);
	let formEl = $state<HTMLFormElement>();
	const error = $derived((form as { error?: string } | null)?.error ?? null);
</script>

<SetupShell title="Add an authenticator app">
	{#snippet lead()}Scan this with 2FAS, Aegis, 1Password, Google Authenticator or similar.{/snippet}
	<div class="flex flex-col items-center">
		<a
			href={data.uri}
			class="block rounded-[16px] border border-line bg-white p-4"
			title="Open in an authenticator app on this device"
		>
			<img
				src={data.qr}
				alt="QR code for your authenticator app"
				width="168"
				height="168"
				class="size-[168px]"
			/>
		</a>
		<p class="mt-3 text-xs text-muted">Can’t scan? Type this key instead</p>
		<p class="mt-1 font-mono text-sm tracking-wider select-all">{data.secret}</p>
	</div>

	<form
		bind:this={formEl}
		method="POST"
		class="mt-6"
		use:enhance={() => {
			busy = true;
			return async ({ update }) => {
				busy = false;
				await update({ reset: false });
				code = '';
			};
		}}
	>
		<p class="idp-label">Then enter the 6-digit code it shows</p>
		<div class="mt-3">
			<CodeInput
				bind:value={code}
				invalid={!!error}
				autofocus
				onComplete={() => formEl?.requestSubmit()}
			/>
		</div>
		{#if error}<p class="mt-3 text-center text-sm text-danger" role="alert">{error}</p>{/if}
		{#if data.replacing}<p class="mt-3 text-center text-xs text-muted">
				This replaces the authenticator app you set up before.
			</p>{/if}
		<Button type="submit" variant="primary" size="lg" block class="mt-5" loading={busy}
			>Turn on</Button
		>
	</form>
	<p class="mt-4 text-center text-sm">
		<a
			class="idp-link"
			href={data.returnTo}
			data-sveltekit-reload={/^https?:/.test(data.returnTo) || undefined}>Cancel</a
		>
	</p>
</SetupShell>
