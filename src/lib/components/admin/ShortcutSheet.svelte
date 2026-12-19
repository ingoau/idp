<!-- `?`: every keyboard shortcut on one card. -->
<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { onMount } from 'svelte';
	import { ui } from './ui.svelte.ts';

	let mod = $state('Ctrl');
	onMount(() => {
		if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) mod = '⌘';
	});

	const groups: [string, [string[], string][]][] = $derived([
		[
			'Anywhere',
			[
				[[mod, 'K'], 'Jump to anything'],
				[['g', 'o'], 'Overview'],
				[['g', 'u'], 'People'],
				[['g', 'g'], 'Groups'],
				[['g', 'c'], 'Apps'],
				[['g', 'a'], 'Activity'],
				[['g', 's'], 'Config'],
				[['n'], 'Invite someone'],
				[['?'], 'This sheet']
			]
		],
		[
			'Lists',
			[
				[['/'], 'Search'],
				[['j'], 'Next'],
				[['k'], 'Previous'],
				[['↵'], 'Open'],
				[['y'], 'Approve the focused request'],
				[['x'], 'Deny the focused request']
			]
		],
		['A person', [[['a'], 'Add to a group']]]
	]);
</script>

<Dialog.Root bind:open={ui.shortcuts}>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			<Dialog.Title class="idp-script text-[2rem]">Shortcuts</Dialog.Title>
			<div class="mt-4 grid gap-6 sm:grid-cols-2">
				{#each groups as [title, keys] (title)}
					<section>
						<h3 class="mb-2 text-xs font-semibold text-muted">{title}</h3>
						<ul class="space-y-2 text-sm">
							{#each keys as [k, label] (label)}
								<li class="flex items-center justify-between gap-3">
									<span>{label}</span>
									<span class="flex gap-1">
										{#each k as key, i (i)}<kbd>{key}</kbd>{/each}
									</span>
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
