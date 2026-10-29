<!-- Small hand-drawn illustrations for friendly states. Ink strokes plus gold "sparkle" ticks. -->
<script lang="ts">
	type Kind =
		| 'box'
		| 'key'
		| 'keys'
		| 'envelope'
		| 'door'
		| 'hourglass'
		| 'search'
		| 'wave'
		| 'tangle'
		| 'lock'
		| 'question'
		| 'shield';
	let {
		kind,
		size = 96,
		class: klass = ''
	}: { kind: Kind; size?: number; class?: string } = $props();
</script>

<svg
	viewBox="0 0 120 100"
	width={size * 1.2}
	height={size}
	fill="none"
	stroke="var(--idp-ink-2)"
	stroke-width="2.2"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	class={klass}
>
	{#if kind === 'box'}
		<path d="M22 38 L58 26 L98 38 L60 52 Z" />
		<path d="M22 38 L24 78 L60 92 L96 78 L98 38" />
		<path d="M60 52 L60 92" />
		<path d="M22 38 L14 50 L50 63 L60 52" />
		<path d="M98 38 L106 50 L70 63 L60 52" />
		<path d="M40 30 L52 20 M80 30 L68 20" />
		<g stroke="var(--idp-accent)"><path d="M86 8 L83 15 M95 13 L89 17 M93 23 L87 22" /></g>
	{:else if kind === 'key'}
		<circle cx="34" cy="52" r="13" />
		<circle cx="34" cy="52" r="4.5" />
		<path d="M47 52 C62 51.5 76 52.5 92 51.5" />
		<path d="M76 52 L76 61 M85 52 L85 59" />
		<g stroke="var(--idp-accent)"><path d="M92 22 L89 30 M101 30 L94 33 M100 41 L93 40" /></g>
	{:else if kind === 'keys'}
		<circle cx="30" cy="42" r="11" />
		<path d="M41 42 C56 41.5 66 42.5 80 41.5 M68 42 L68 49 M76 42 L76 48" />
		<circle cx="42" cy="64" r="11" />
		<path d="M53 64 C68 63.5 78 64.5 92 63.5 M80 64 L80 71 M88 64 L88 70" />
		<g stroke="var(--idp-accent)"><path d="M92 18 L89 26 M101 26 L94 29 M100 37 L93 36" /></g>
	{:else if kind === 'envelope'}
		<path d="M24 34 C48 33 74 33 98 32 L98 82 C74 83 48 83 26 82 Z" />
		<path d="M24 34 C40 46 50 56 60 60 C70 56 82 46 98 32" />
		<g stroke="var(--idp-accent)"><path d="M92 14 L88 22 M101 20 L94 24 M100 31 L93 31" /></g>
	{:else if kind === 'door'}
		<path d="M38 14 L82 14 L82 86" />
		<path d="M38 14 L38 88 L62 94 L62 22 Z" />
		<circle cx="56" cy="56" r="1.8" />
		<g stroke="var(--idp-accent)"><path d="M90 36 L98 32 M91 50 L100 50 M90 64 L98 68" /></g>
	{:else if kind === 'hourglass'}
		<path d="M40 12 L80 12 M40 88 L80 88" />
		<path d="M44 12 C44 36 70 40 70 50 C70 60 44 64 44 88" />
		<path d="M76 12 C76 36 50 40 50 50 C50 60 76 64 76 88" />
		<g stroke="var(--idp-accent)"><path d="M52 84 C56 77 64 77 68 84" /></g>
	{:else if kind === 'search'}
		<circle cx="52" cy="44" r="20" />
		<path d="M66 58 L82 74" />
		<path d="M44 40 C48 36 54 36 58 40" />
		<path d="M30 90 L36 90 M42 90 L48 90 M54 90 L60 90 M66 90 L72 90 M78 90 L84 90" />
		<g stroke="var(--idp-accent)"><path d="M84 18 L81 25 M92 24 L86 27" /></g>
	{:else if kind === 'wave'}
		<path
			d="M46 74 C38 66 34 56 36 50 C37 46 42 46 44 50 L48 58 L46 26 C46 21 53 21 53 26 L54 48 L54 20 C54 15 61 15 61 20 L62 48 L63 24 C63 19 70 19 70 24 L70 52 L72 36 C72 31 79 31 78 37 L76 64 C74 78 66 88 56 88 C51 88 48 80 46 74 Z"
		/>
		<g stroke="var(--idp-accent)"
			><path d="M84 22 C89 27 89 34 86 39 M90 16 C97 23 97 34 92 42" /></g
		>
	{:else if kind === 'tangle'}
		<path
			d="M8 52 C20 50 26 34 34 38 C42 42 36 66 44 64 C52 62 52 30 62 36 C72 42 56 62 66 62 C76 62 74 46 68 46 C62 46 66 62 78 62 C88 62 92 60 100 58"
		/>
		<g stroke="var(--idp-accent)"><path d="M98 18 L95 26 M106 26 L99 29 M105 37 L98 36" /></g>
	{:else if kind === 'lock'}
		<rect x="40" y="46" width="40" height="34" rx="6" />
		<path d="M47 46 L47 36 C47 26 73 26 73 36 L73 46" />
		<path d="M60 58 L60 68" />
		<g stroke="var(--idp-accent)"
			><path d="M24 22 L30 30 M18 38 L27 39 M96 24 L90 31 M102 40 L93 40" /></g
		>
	{:else if kind === 'question'}
		<path d="M48 34 C48 22 74 20 74 34 C74 44 60 44 60 56 M60 68 L60 70" />
		<g stroke="var(--idp-accent)"><path d="M30 26 L36 32 M26 44 L34 44" /></g>
	{:else if kind === 'shield'}
		<path
			d="M60 14 C72 22 84 22 92 22 C92 54 84 74 60 88 C36 74 28 54 28 22 C36 22 48 22 60 14 Z"
		/>
		<path d="M46 52 L56 62 L76 40" />
	{/if}
</svg>
