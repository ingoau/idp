<!-- A small "are you sure" dialog with optional extra content. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { AlertDialog } from 'bits-ui';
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

	let content = $state<HTMLElement | null>(null);
	// An alert dialog focuses itself by default; keep focusing the first field, else Cancel.
	function focusFirst(e: Event) {
		e.preventDefault();
		requestAnimationFrame(() =>
			content
				?.querySelector<HTMLElement>(':is(input, select, textarea, button):not([disabled])')
				?.focus({ preventScroll: true })
		);
	}
</script>

<AlertDialog.Root bind:open>
	<AlertDialog.Portal>
		<AlertDialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<AlertDialog.Content
			bind:ref={content}
			onOpenAutoFocus={focusFirst}
			class="idp-dialog fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			<AlertDialog.Title class="text-lg font-bold">{title}</AlertDialog.Title>
			{#if body}<AlertDialog.Description class="mt-1.5 text-sm leading-relaxed text-ink-2">
					{body}
				</AlertDialog.Description>{/if}
			<form
				onsubmit={(e) => {
					e.preventDefault();
					void onconfirm();
				}}
			>
				{@render children?.()}
				<div class="mt-5 flex justify-end gap-2">
					<AlertDialog.Cancel>
						{#snippet child({ props })}<Button {...props}>Cancel</Button>{/snippet}
					</AlertDialog.Cancel>
					<Button type="submit" variant={danger ? 'danger' : 'primary'} loading={busy} {disabled}>
						{confirm}
					</Button>
				</div>
			</form>
		</AlertDialog.Content>
	</AlertDialog.Portal>
</AlertDialog.Root>
