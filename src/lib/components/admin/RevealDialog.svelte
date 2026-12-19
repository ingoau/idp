<!-- A link shown once (setup / reset links): boxed CopyField, then gone. -->
<script lang="ts">
	import { Dialog } from 'bits-ui';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import { ui } from './ui.svelte.ts';

	const r = $derived(ui.reveal);
	const days = $derived(r?.expiresAt ? Math.round((r.expiresAt - Date.now()) / 86400e3) : null);
	const mins = $derived(r?.expiresAt ? Math.round((r.expiresAt - Date.now()) / 60e3) : null);
</script>

<Dialog.Root
	open={!!r}
	onOpenChange={(o) => {
		if (!o) ui.reveal = null;
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-1/2 left-1/2 z-50 w-[min(460px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			{#if r}
				<Dialog.Title class="idp-script text-[2rem]">{r.title}</Dialog.Title>
				{#if r.body}<Dialog.Description class="mt-1.5 text-sm leading-relaxed text-ink-2">
						{r.body}
					</Dialog.Description>{/if}
				<div class="mt-5"><CopyField value={r.url} size="sm" /></div>
				{#if r.expiresAt}
					<p class="mt-4 text-xs text-muted">
						Works once and expires {days && days >= 1
							? `in ${days} ${days === 1 ? 'day' : 'days'}`
							: `in ${mins} minutes`}.
					</p>
				{/if}
				<div class="mt-5 flex justify-end">
					<Button variant="primary" onclick={() => (ui.reveal = null)}>Done</Button>
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
