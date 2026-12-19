<!-- A small "are you sure" dialog with optional extra content. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Dialog } from 'bits-ui';
	import Button from '#lib/components/Button.svelte';

	let {
		open = $bindable(false),
		title,
		body,
		confirm = 'Confirm',
		danger = false,
		busy = false,
		disabled = false,
		onconfirm,
		children
	}: {
		open?: boolean;
		title: string;
		body?: string;
		confirm?: string;
		danger?: boolean;
		busy?: boolean;
		disabled?: boolean;
		onconfirm: () => unknown;
		children?: Snippet;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			<Dialog.Title class="text-lg font-bold">{title}</Dialog.Title>
			{#if body}<Dialog.Description class="mt-1.5 text-sm leading-relaxed text-ink-2">
					{body}
				</Dialog.Description>{/if}
			<form
				onsubmit={(e) => {
					e.preventDefault();
					void onconfirm();
				}}
			>
				{@render children?.()}
				<div class="mt-5 flex justify-end gap-2">
					<Button onclick={() => (open = false)}>Cancel</Button>
					<Button type="submit" variant={danger ? 'danger' : 'primary'} loading={busy} {disabled}>
						{confirm}
					</Button>
				</div>
			</form>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
