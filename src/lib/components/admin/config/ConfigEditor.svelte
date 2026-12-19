<!--
	One config value: read-only text, or (writable mode) an inline editor that writes it into
	the file that defines the item. Saving is a sensitive action, so it may ask for the passkey check.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { Check, Pencil } from '@lucide/svelte';
	import { Switch, ToggleGroup } from 'bits-ui';
	import Button from '#lib/components/Button.svelte';
	import LevelBadge from '#lib/components/LevelBadge.svelte';
	import { act } from '../ui.svelte.ts';

	type Kind = 'level' | 'list' | 'bool' | 'duration' | 'string';
	type Problem = { file?: string; line?: number; message: string; hint?: string };
	let {
		section,
		key,
		field,
		value,
		kind,
		options = [],
		writable,
		label,
		hint,
		placeholder = ''
	}: {
		section: 'clients' | 'groups';
		key: string;
		field: string;
		value: string | string[] | boolean | null | undefined;
		kind: Kind;
		options?: string[];
		writable: boolean;
		label?: string;
		hint?: string;
		placeholder?: string;
	} = $props();

	let editing = $state(false);
	let busy = $state(false);
	let draft = $state('');
	let picked = $state<string[]>([]);
	let problems = $state<Problem[]>([]);
	let pencil = $state<HTMLButtonElement>();
	let editor = $state<HTMLDivElement>();

	const display = $derived(
		Array.isArray(value)
			? value.length
				? value.join(', ')
				: '—'
			: typeof value === 'boolean'
				? value
					? 'true'
					: 'false'
				: value || '—'
	);

	async function start() {
		problems = [];
		draft = Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value);
		picked = Array.isArray(value) ? [...value] : [];
		editing = true;
		await tick();
		editor?.querySelector<HTMLElement>('input,button:not([disabled])')?.focus();
	}
	/** Close the editor and put focus back on the pencil. */
	async function stop() {
		editing = false;
		await tick();
		pencil?.focus();
	}
	async function save(v: string) {
		busy = true;
		problems = [];
		const r = await act('/admin?/setConfig', { section, key, field, value: v });
		busy = false;
		if (r.ok) await stop();
		else if (Array.isArray(r.data?.problems)) problems = r.data.problems as Problem[];
	}
	function toggle(o: string) {
		picked = picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o];
	}
	const listOptions = $derived([...new Set([...options, ...(Array.isArray(value) ? value : [])])]);
</script>

<div class="flex flex-col gap-2 px-4 py-3 sm:px-5">
	<div class="flex items-center gap-3">
		<div class="min-w-0 flex-1">
			<div class="text-sm font-semibold">{label ?? field}</div>
			<div class="font-mono text-[0.7rem] text-muted">{field}{hint ? ` · ${hint}` : ''}</div>
		</div>
		{#if kind === 'bool' && writable}
			<!-- Shows the saved value; a click only saves, and the switch moves once that lands. -->
			<Switch.Root
				bind:checked={() => !!value, (v) => save(v ? 'true' : 'false')}
				aria-label={label ?? field}
				disabled={busy}
				class="inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-line bg-field px-0.5 transition-colors data-[state=checked]:border-ink data-[state=checked]:bg-ink"
			>
				<Switch.Thumb
					class="block size-5 rounded-full bg-card shadow transition-[translate] duration-200 ease-[var(--idp-spring)] data-[state=checked]:translate-x-3.5"
				/>
			</Switch.Root>
		{:else if !editing}
			{#if kind === 'level' && typeof value === 'string'}<LevelBadge level={value} />{:else}<span
					class="max-w-[55%] truncate text-right font-mono text-[0.8rem] text-ink-2"
					title={display}
				>
					{display}
				</span>{/if}
			{#if writable}
				<button
					type="button"
					class="shrink-0 rounded-md p-1.5 text-faint hover:bg-field hover:text-ink"
					aria-label="Edit {label ?? field}"
					bind:this={pencil}
					onclick={start}
				>
					<Pencil class="size-3.5" />
				</button>
			{/if}
		{/if}
	</div>

	{#if editing}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			bind:this={editor}
			class="contents"
			onkeydown={(e) => {
				if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					void stop();
				}
			}}
		>
			{#if kind === 'level'}
				<div class="flex flex-wrap items-center gap-2">
					<!-- Shows the saved level; each click saves (the current one too, as before), arrows only move focus. -->
					<ToggleGroup.Root
						type="single"
						bind:value={
							() => (typeof value === 'string' ? value : ''),
							(v) => save(v || (typeof value === 'string' ? value : ''))
						}
						disabled={busy}
						aria-label={label ?? field}
						class="flex flex-wrap items-center gap-2"
					>
						{#each ['basic', 'mfa', 'strong'] as l (l)}
							<ToggleGroup.Item
								value={l}
								class="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[0.8rem] font-medium hover:border-faint data-[state=on]:border-ink data-[state=on]:bg-ink data-[state=on]:text-page"
							>
								{#if value === l}<Check class="size-3.5" />{/if}{l}
							</ToggleGroup.Item>
						{/each}
					</ToggleGroup.Root>
					<Button size="sm" variant="ghost" onclick={stop}>Cancel</Button>
				</div>
			{:else if kind === 'list'}
				<div class="flex flex-wrap gap-2">
					{#each listOptions as o (o)}
						<button
							type="button"
							aria-pressed={picked.includes(o)}
							onclick={() => toggle(o)}
							class="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[0.75rem] font-medium {picked.includes(
								o
							)
								? 'border-ink bg-ink text-page'
								: 'border-line bg-card text-ink-2 hover:border-faint'}"
						>
							{#if picked.includes(o)}<Check class="size-3" />{/if}{o === '*' ? '* everyone' : o}
						</button>
					{/each}
				</div>
				<div class="flex justify-end gap-2">
					<Button size="sm" variant="ghost" onclick={stop}>Cancel</Button>
					<Button size="sm" variant="primary" loading={busy} onclick={() => save(picked.join(','))}>
						Save
					</Button>
				</div>
			{:else}
				<form
					class="flex gap-2"
					onsubmit={(e) => {
						e.preventDefault();
						void save(draft);
					}}
				>
					<input
						class="idp-input !h-8 !py-1 !text-sm {kind === 'duration' ? 'font-mono' : ''}"
						bind:value={draft}
						aria-label={label ?? field}
						{placeholder}
						list={options.length ? `opts-${section}-${key}-${field}` : undefined}
					/>
					{#if options.length}<datalist id="opts-{section}-{key}-{field}">
							{#each options as o (o)}<option value={o}></option>{/each}
						</datalist>{/if}
					<Button size="sm" variant="ghost" onclick={stop}>Cancel</Button>
					<Button size="sm" variant="primary" type="submit" loading={busy}>Save</Button>
				</form>
			{/if}
		</div>
	{/if}

	{#if problems.length}
		<ul
			class="space-y-1 rounded-[10px] bg-red-50 px-3 py-2 text-xs text-red-800 dark:bg-red-500/10 dark:text-red-200"
		>
			{#each problems as p, i (i)}
				<li>
					{#if p.file}<span class="font-mono">{p.file}{p.line ? `:${p.line}` : ''}</span> ·
					{/if}{p.message}{p.hint ? `. ${p.hint}` : ''}
				</li>
			{/each}
		</ul>
	{/if}
</div>
