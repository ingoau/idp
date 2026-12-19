<!-- "Quick check, Ingo": the passkey prompt for sensitive actions (the sudo window). -->
<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { KeyRound } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import Button from '#lib/components/Button.svelte';
	import { signInWithPasskey } from '#lib/passkey.ts';
	import { ui, finishSudo, returnSudoFocus } from './ui.svelte.ts';

	let { first, minutes = 15 }: { first: string; minutes?: number } = $props();
	let busy = $state(false);
	let err = $state('');

	async function go() {
		busy = true;
		err = '';
		try {
			await signInWithPasskey({ purpose: 'sudo', uv: 'required' });
			await invalidateAll();
			finishSudo(true);
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root
	open={ui.sudo.open}
	onOpenChange={(o) => {
		if (!o) finishSudo(false);
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-[60] bg-black/25" />
		<Dialog.Content
			onCloseAutoFocus={(e) => {
				e.preventDefault();
				returnSudoFocus();
			}}
			class="idp-dialog fixed top-1/2 left-1/2 z-[70] w-[min(380px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] border border-line bg-card px-7 pt-7 pb-6 text-center shadow-2xl"
		>
			<div class="mx-auto flex size-12 items-center justify-center rounded-full bg-ink text-page">
				<KeyRound class="size-5" />
			</div>
			<Dialog.Title class="idp-script mt-4 text-[2rem]">Quick check, {first}</Dialog.Title>
			<Dialog.Description class="mt-2 text-sm leading-relaxed text-ink-2">
				{ui.sudo.reason} Use your passkey and you won’t be asked again for {ui.sudo.minutes ??
					minutes} minutes.
			</Dialog.Description>
			{#if err}<p class="mt-3 text-sm text-danger">{err}</p>{/if}
			<div class="mt-5 flex flex-col gap-2.5">
				<Button variant="primary" size="lg" block loading={busy} onclick={go}>Use passkey</Button>
				<Button size="lg" block onclick={() => finishSudo(false)}>Cancel</Button>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
