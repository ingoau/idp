<script lang="ts">
	import AppIcon from './AppIcon.svelte';
	let {
		app,
		number,
		onpin
	}: {
		app: { name: string; icon: string; iconUrl?: string; url: string; locked: boolean };
		number?: number;
		onpin?: () => void;
	} = $props();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let longPressed = false;
	function down() {
		longPressed = false;
		timer = setTimeout(() => {
			longPressed = true;
			navigator.vibrate?.(10);
			onpin?.();
		}, 550);
	}
	function up() {
		clearTimeout(timer);
	}
</script>

<a
	href={app.locked ? '/security' : app.url}
	class="group relative flex h-[116px] w-full flex-col items-center justify-center gap-3 rounded-[16px] border border-line bg-card px-2 text-center transition hover:-translate-y-0.5 hover:border-faint hover:shadow-[0_6px_20px_-12px_rgba(0,0,0,0.25)] {app.locked
		? 'opacity-50'
		: ''}"
	title={app.locked ? `${app.name} needs a stronger sign-in. Set it up under Security.` : app.name}
	onpointerdown={down}
	onpointerup={up}
	onpointerleave={up}
	onclick={(e) => {
		if (longPressed) e.preventDefault();
	}}
	oncontextmenu={(e) => {
		if (onpin) {
			e.preventDefault();
			onpin();
		}
	}}
>
	{#if number}<span
			class="absolute top-2 right-2 flex size-5 items-center justify-center rounded-md border border-line text-[0.65rem] text-muted"
			>{number}</span
		>{/if}
	<AppIcon icon={app.icon} url={app.iconUrl} name={app.name} size={44} />
	<span
		class="line-clamp-2 text-[0.8rem] leading-tight font-semibold [overflow-wrap:anywhere] md:text-[0.9rem] {app.locked
			? 'text-muted'
			: ''}">{app.name}</span
	>
</a>
