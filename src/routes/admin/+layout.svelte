<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { tinykeys } from 'tinykeys';
	import AdminShell from '#lib/components/admin/AdminShell.svelte';
	import CommandPalette from '#lib/components/admin/CommandPalette.svelte';
	import SudoDialog from '#lib/components/admin/SudoDialog.svelte';
	import RevealDialog from '#lib/components/admin/RevealDialog.svelte';
	import ShortcutSheet from '#lib/components/admin/ShortcutSheet.svelte';
	import InviteDialog from '#lib/components/admin/InviteDialog.svelte';
	import { ui, typing } from '#lib/components/admin/ui.svelte.ts';
	import { connectLive } from '#lib/live.svelte.ts';

	let { data, children } = $props();

	onMount(() => {
		const off = connectLive();
		const nav = (href: string) => (e: KeyboardEvent) => {
			if (typing(e)) return;
			e.preventDefault();
			void goto(href);
		};
		const unbind = tinykeys(window, {
			'$mod+k': (e) => {
				e.preventDefault();
				ui.palette = !ui.palette;
			},
			'g o': nav('/admin'),
			'g u': nav('/admin/people'),
			'g g': nav('/admin/groups'),
			'g c': nav('/admin/apps'),
			'g a': nav('/admin/activity'),
			'g s': nav('/admin/config'),
			n: (e) => {
				if (typing(e)) return;
				e.preventDefault();
				ui.invite = true;
			},
			'Shift+?': (e) => {
				if (typing(e)) return;
				e.preventDefault();
				ui.shortcuts = true;
			}
		});
		return () => {
			unbind();
			off();
		};
	});
</script>

<svelte:head><title>Admin · {data.brandName}</title></svelte:head>

<AdminShell
	brand={data.brandName}
	user={data.admin}
	peopleCount={data.index.people.length}
	needsCount={data.needsCount}
	sudoUntil={data.sudoUntil}
	migration={data.migration}
	configOk={data.configOk}
>
	{@render children()}
</AdminShell>

<CommandPalette index={data.index} />
<SudoDialog first={data.admin.name.split(' ')[0]} minutes={data.sudoWindowMin} />
<RevealDialog />
<ShortcutSheet />
<InviteDialog groups={data.index.groups} />
