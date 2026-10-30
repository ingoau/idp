<!-- The centred column used by sign-in, step-up, consent, enrolment and friendly error pages. -->
<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import { page } from '$app/state';
	import AppIcon from './AppIcon.svelte';
	import Avatar from './Avatar.svelte';
	import Doodle from './Doodle.svelte';
	import { Shield, CircleHelp } from '@lucide/svelte';

	type Context =
		| {
				kind: 'chip';
				label: string;
				title: string;
				icon?: string;
				iconUrl?: string;
				glyph?: 'shield' | 'help' | 'initial';
				initial?: string;
		  }
		| {
				kind: 'pair';
				label: string;
				title: string;
				icon?: string;
				iconUrl?: string;
				user: string;
				arrow?: 'left' | 'both';
		  }
		| { kind: 'doodle'; doodle: ComponentProps<typeof Doodle>['kind'] }
		| {
				kind: 'app-doodle';
				icon?: string;
				iconUrl?: string;
				title: string;
				doodle: 'tangle' | 'lock' | 'question';
		  };

	let {
		title,
		context,
		lead,
		children,
		footer,
		wide = false
	}: {
		title: string;
		context?: Context;
		lead?: Snippet;
		children?: Snippet;
		footer?: Snippet;
		wide?: boolean;
	} = $props();
	const brand = $derived((page.data as { brand?: { name: string } }).brand?.name ?? 'idp');
</script>

<svelte:head><title>{title} · {brand}</title></svelte:head>

<main class="flex min-h-dvh items-start justify-center px-5 pt-[12vh] pb-16 sm:pt-[16vh]">
	<div class="w-full {wide ? 'max-w-[432px]' : 'max-w-[412px]'} text-center">
		<div class="mb-5 text-[0.95rem] font-bold text-muted">{brand}</div>

		{#if context?.kind === 'chip'}
			<div class="idp-card mb-7 flex items-center gap-3 px-4 py-3 text-left">
				{#if context.glyph === 'shield'}
					<span class="flex size-7 items-center justify-center rounded-md bg-field"
						><Shield class="size-4" /></span
					>
				{:else if context.glyph === 'help'}
					<span class="flex size-7 items-center justify-center rounded-md bg-field"
						><CircleHelp class="size-4" /></span
					>
				{:else if context.glyph === 'initial'}
					<span
						class="flex size-7 items-center justify-center rounded-md bg-field text-sm font-semibold"
						>{context.initial}</span
					>
				{:else}
					<AppIcon icon={context.icon} url={context.iconUrl} name={context.title} size={30} />
				{/if}
				<div class="leading-tight">
					<div class="text-xs text-muted">{context.label}</div>
					<div class="text-[0.95rem] font-semibold">{context.title}</div>
				</div>
			</div>
		{:else if context?.kind === 'pair'}
			<div class="mb-7 flex flex-col items-center gap-2">
				<div class="flex items-center gap-3">
					<span class="idp-card flex size-[68px] items-center justify-center !rounded-[18px]">
						<AppIcon icon={context.icon} url={context.iconUrl} name={context.title} size={40} />
					</span>
					<svg
						width="58"
						height="16"
						viewBox="0 0 58 16"
						fill="none"
						stroke="var(--idp-faint)"
						stroke-width="1.6"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<path d="M4 8 C16 4 22 12 34 8 C42 5 48 9 54 8" />
						<path d="M10 3 L3 8 L10 13" />
						{#if context.arrow === 'both'}<path d="M48 3 L55 8 L48 13" />{/if}
					</svg>
					<Avatar name={context.user} size={58} neutral />
				</div>
				<div class="text-sm text-muted">
					{context.label} <span class="font-semibold text-ink">{context.title}</span>
				</div>
			</div>
		{:else if context?.kind === 'doodle'}
			<div class="mb-5 flex justify-center"><Doodle kind={context.doodle} size={84} /></div>
		{:else if context?.kind === 'app-doodle'}
			<div class="relative mx-auto mb-6 flex h-[100px] w-[260px] items-center justify-center">
				{#if context.doodle === 'tangle'}
					<span
						class="idp-card absolute left-[42px] z-10 flex size-[84px] items-center justify-center !rounded-[22px]"
					>
						<AppIcon icon={context.icon} url={context.iconUrl} name={context.title} size={48} />
					</span>
					<Doodle kind="tangle" size={70} class="absolute left-[120px]" />
				{:else}
					<span
						class="idp-card relative flex size-[84px] items-center justify-center !rounded-[22px]"
					>
						<span class={context.doodle === 'lock' ? 'opacity-50' : ''}
							><AppIcon
								icon={context.icon}
								url={context.iconUrl}
								name={context.title}
								size={46}
							/></span
						>
						{#if context.doodle === 'lock'}
							<svg
								class="absolute -right-5 -bottom-4"
								width="44"
								height="44"
								viewBox="0 0 44 44"
								fill="var(--idp-page)"
								stroke="var(--idp-ink-2)"
								stroke-width="2"
								stroke-linecap="round"
								><path d="M4 8 L14 18" /><rect x="14" y="18" width="22" height="20" rx="4" /><path
									d="M18 18 L18 13 C18 6 32 6 32 13 L32 18"
								/><path d="M25 25 L25 31" /></svg
							>
						{:else}
							<svg
								class="absolute -top-3 -right-6"
								width="36"
								height="44"
								viewBox="0 0 36 44"
								fill="none"
								stroke="var(--idp-ink-2)"
								stroke-width="2"
								stroke-linecap="round"
								><path d="M6 12 C6 2 28 2 28 12 C28 20 18 20 18 30 M18 38 L18 39" /></svg
							>
						{/if}
					</span>
					<svg
						class="absolute top-2 left-[60px]"
						width="150"
						height="40"
						viewBox="0 0 150 40"
						fill="none"
						stroke="var(--idp-accent)"
						stroke-width="2"
						stroke-linecap="round"
						><path d="M12 8 L18 15 M4 22 L13 23 M138 10 L131 16 M146 24 L137 25" /></svg
					>
				{/if}
			</div>
		{/if}

		<h1 id="auth-title" tabindex="-1" class="idp-script text-[2.6rem] outline-none">{title}</h1>
		{#if lead}
			<p class="mx-auto mt-3 max-w-[400px] text-[0.95rem] leading-relaxed text-ink-2">
				{@render lead()}
			</p>
		{/if}

		<div class="mt-6 text-left">
			{@render children?.()}
		</div>

		{#if footer}
			<div class="mt-7 border-t border-line pt-5 text-[0.8rem] text-muted">{@render footer()}</div>
		{/if}
	</div>
</main>
