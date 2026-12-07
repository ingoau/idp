<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import Button from '#lib/components/Button.svelte';
	import Mark from '#lib/components/Mark.svelte';
	import SetupShell from '#lib/components/portal/SetupShell.svelte';

	let { data, form } = $props();
	let busy = $state(false);
	let saved = $state(false);
	const codes = $derived((form as { codes?: string[] } | null)?.codes ?? null);
	const text = $derived(
		codes
			? `${data.brand.name} recovery codes for @${data.me?.username}\nEach code works once.\n\n${codes.map((c, i) => `${String(i + 1).padStart(2)}. ${c}`).join('\n')}\n`
			: ''
	);

	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied');
		} catch {
			toast.error('Couldn’t copy. Select them and copy by hand.');
		}
	}
	function download() {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
		a.download = `${data.brand.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-recovery-codes.txt`;
		a.click();
		URL.revokeObjectURL(a.href);
	}
	function done() {
		if (/^https?:/.test(data.returnTo)) location.assign(data.returnTo);
		else void goto(data.returnTo, { invalidateAll: true });
	}
</script>

{#if codes}
	<SetupShell title="Your recovery codes">
		{#snippet lead()}Each one works once if you can’t use a passkey. <strong
				class="font-semibold text-ink"
			>
				You won’t see these again
			</strong>, so save them now.{/snippet}
		<Mark type="box" block padding={2}>
			<ol class="grid grid-cols-2 gap-x-6 gap-y-2 px-4 py-3.5 font-mono text-[0.92rem]">
				{#each codes as c, i (c)}
					<li class="flex gap-3">
						<span class="w-5 text-right text-faint">{i + 1}</span><span
							class="tracking-wide select-all"
						>
							{c}
						</span>
					</li>
				{/each}
			</ol>
		</Mark>
		<div class="no-print mt-5 flex justify-center gap-2">
			<Button size="sm" onclick={copy}>Copy</Button>
			<Button size="sm" onclick={download}>Download .txt</Button>
			<Button size="sm" onclick={() => print()}>Print</Button>
		</div>
		<label class="no-print mt-5 flex items-center gap-2.5 text-sm text-ink-2">
			<input type="checkbox" bind:checked={saved} class="size-4 accent-[var(--idp-ink)]" />
			I’ve put these somewhere safe, like a password manager
		</label>
		<Button
			variant="primary"
			size="lg"
			block
			class="no-print mt-4"
			disabled={!saved}
			onclick={done}
		>
			Done
		</Button>
	</SetupShell>
{:else}
	<SetupShell title={data.existing.total ? 'Make new recovery codes' : 'Recovery codes'}>
		{#snippet lead()}
			{#if data.existing.total}
				You have {data.existing.left} of {data.existing.total} left. New codes replace all of them, so
				the old ones stop working.
			{:else}
				A short list of one-time codes that get you back in if you lose your passkeys. Keep them
				somewhere safe.
			{/if}
		{/snippet}
		<form
			method="POST"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					busy = false;
					await update();
				};
			}}
		>
			<Button type="submit" variant="primary" size="lg" block loading={busy}>
				{data.existing.total ? 'Make new codes' : 'Make my codes'}
			</Button>
		</form>
		<p class="mt-4 text-center text-sm"><button class="idp-link" onclick={done}>Cancel</button></p>
	</SetupShell>
{/if}
