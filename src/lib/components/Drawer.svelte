<!--
  A bottom drawer for phones (vaul-svelte, the drawer shadcn-svelte uses): slides up, follows
  your finger, and closes when you swipe it down, tap outside, press Escape or use Close.
  Focus starts on Close, so Enter can't trigger anything in the drawer by accident.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Drawer } from 'vaul-svelte';
	import { X } from '@lucide/svelte';

	let {
		open = $bindable(false),
		title,
		children
	}: {
		open?: boolean;
		/** For screen readers; the drawer's content usually says it visually. */
		title: string;
		children: Snippet;
	} = $props();

	let close = $state<HTMLElement | null>(null);
</script>

<Drawer.Root bind:open>
	<Drawer.Portal>
		<Drawer.Overlay class="fixed inset-0 z-40 bg-black/30" />
		<Drawer.Content
			class="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col rounded-t-3xl border-t border-line bg-card px-6 pb-[max(env(safe-area-inset-bottom),1.5rem)] shadow-2xl outline-none"
			onOpenAutoFocus={(e) => {
				e.preventDefault();
				close?.focus();
			}}
		>
			<div class="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-line" aria-hidden="true"></div>
			<div class="flex justify-end">
				<Drawer.Close
					bind:ref={close}
					class="-mr-2 flex size-11 items-center justify-center rounded-full text-muted hover:text-ink"
					aria-label="Close"
				>
					<X class="size-5" />
				</Drawer.Close>
			</div>
			<Drawer.Title class="sr-only">{title}</Drawer.Title>
			<div class="min-h-0 overflow-y-auto">
				{@render children()}
			</div>
		</Drawer.Content>
	</Drawer.Portal>
</Drawer.Root>
