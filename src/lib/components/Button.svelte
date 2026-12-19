<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes, HTMLAnchorAttributes } from 'svelte/elements';

	type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
	type Size = 'sm' | 'md' | 'lg';
	type Props = {
		variant?: Variant;
		size?: Size;
		href?: string;
		block?: boolean;
		loading?: boolean;
		icon?: Snippet;
		children?: Snippet;
		class?: string;
	} & Omit<HTMLButtonAttributes, 'class'> &
		Omit<HTMLAnchorAttributes, 'class'>;

	let {
		variant = 'secondary',
		size = 'md',
		href,
		block = false,
		loading = false,
		icon,
		children,
		class: klass = '',
		disabled,
		type = 'button',
		...rest
	}: Props = $props();

	const base =
		'inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap transition-[background,color,border-color,box-shadow,opacity,scale] duration-150 select-none motion-safe:active:scale-[0.97] disabled:pointer-events-none aria-disabled:pointer-events-none';
	const variants: Record<Variant, string> = {
		primary:
			'bg-ink text-page hover:opacity-90 disabled:bg-field aria-disabled:bg-field disabled:text-muted aria-disabled:text-muted',
		secondary: 'bg-card text-ink border border-line hover:border-faint disabled:text-faint',
		ghost: 'text-muted hover:text-ink hover:bg-field disabled:text-faint',
		danger: 'bg-card text-danger border border-line hover:border-danger',
		link: 'text-muted hover:text-ink font-normal !px-0 !h-auto'
	};
	const sizes: Record<Size, string> = {
		sm: 'h-8 px-3 text-[0.8rem] rounded-[9px]',
		md: 'h-10 px-4 text-sm rounded-[10px]',
		lg: 'h-12 px-5 text-[0.95rem] rounded-[12px]'
	};
	const cls = $derived(
		`${base} ${variants[variant]} ${sizes[size]} ${block ? 'w-full' : ''} ${klass}`
	);
</script>

{#if href && !disabled}
	<a {href} class={cls} {...rest as HTMLAnchorAttributes}>
		{#if icon}{@render icon()}{/if}
		{@render children?.()}
	</a>
{:else}
	<button
		{type}
		class={cls}
		disabled={disabled || loading}
		aria-busy={loading}
		{...rest as HTMLButtonAttributes}
	>
		{#if loading}
			<span class="size-4 animate-spin rounded-full border-2 border-current border-r-transparent"
			></span>
		{:else if icon}
			{@render icon()}
		{/if}
		{@render children?.()}
	</button>
{/if}
