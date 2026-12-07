<!-- One file's diff hunks, red/green lines, with problems underlined on the line they point at. -->
<script lang="ts">
	import Mark from '#lib/components/Mark.svelte';

	type Problem = { file?: string; line?: number; message: string; hint?: string };
	let {
		file,
		hunks,
		problems = []
	}: {
		file: string;
		hunks: { oldStart: number; newStart: number; lines: string[] }[];
		problems?: Problem[];
	} = $props();

	const rows = $derived(
		hunks.map((h) => {
			let n = h.newStart;
			return h.lines
				.filter((l) => !l.startsWith('\\'))
				.map((l) => {
					const sign = l[0] === '+' || l[0] === '-' ? l[0] : ' ';
					const line = sign === '-' ? null : n++;
					const here =
						line === null ? [] : problems.filter((p) => p.file === file && p.line === line);
					return { sign, text: l.slice(1), line, problems: here };
				});
		})
	);
</script>

<div class="overflow-x-auto font-mono text-[0.78rem] leading-relaxed">
	<div class="px-4 pb-1 text-muted sm:px-5">{file}</div>
	{#each rows as hunk, hi (hi)}
		{#if hi > 0}<div class="px-4 text-faint sm:px-5">⋯</div>{/if}
		{#each hunk as r, i (i)}
			<div
				class="flex min-w-max gap-3 px-4 sm:px-5 {r.sign === '+'
					? 'bg-green-50 text-green-900 dark:bg-green-500/10 dark:text-green-200'
					: r.sign === '-'
						? 'bg-red-50 text-red-800 dark:bg-red-500/10 dark:text-red-200'
						: 'text-ink-2'}"
			>
				<span class="w-7 shrink-0 text-right text-faint select-none">{r.line ?? ''}</span>
				<span class="w-3 shrink-0 select-none">{r.sign === ' ' ? '' : r.sign}</span>
				<span class="whitespace-pre">
					{#if r.problems.length}<Mark type="underline" color="#dc2626">
							{r.text}
						</Mark>{:else}{r.text}{/if}
				</span>
			</div>
			{#each r.problems as p, pi (pi)}
				<div class="flex gap-3 px-4 py-1 font-sans text-[0.8rem] text-danger sm:px-5">
					<span class="w-7 shrink-0"></span><span class="w-3 shrink-0"></span>
					<span class="whitespace-normal">
						line {p.line}: {p.message}{p.hint ? `. ${p.hint}` : ''}
					</span>
				</div>
			{/each}
		{/each}
	{/each}
</div>
