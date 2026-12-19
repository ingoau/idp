<!-- Small hand-drawn illustrations for friendly states. Ink strokes plus gold "sparkle" ticks. -->
<!-- Keep site/src/components/Doodle.astro in step.
     The 'wave' hand is Phosphor Icons' hand-waving (thin), https://github.com/phosphor-icons/core, under this licence:

     MIT License

     Copyright (c) 2023 Phosphor Icons

     Permission is hereby granted, free of charge, to any person obtaining a copy
     of this software and associated documentation files (the "Software"), to deal
     in the Software without restriction, including without limitation the rights
     to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
     copies of the Software, and to permit persons to whom the Software is
     furnished to do so, subject to the following conditions:

     The above copyright notice and this permission notice shall be included in all
     copies or substantial portions of the Software.

     THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
     IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
     FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
     AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
     LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
     OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
     SOFTWARE. -->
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
		<path d="M60 30.8 L87 46.4 L60 62 L33 46.4 Z" fill="var(--idp-ink-2)" fill-opacity="0.08" />
		<path d="M60 30.8 L56.1 18.3 L29.1 33.9 L33 46.4 M60 30.8 L63.9 18.3 L90.9 33.9 L87 46.4" />
		<path d="M87 62 L87 74.4 M60 62 L60 90 M33 62 L33 74.4 M33 74.4 L60 90 M60 90 L87 74.4" />
		<path d="M60 62 L68 73 L94.9 57.4 L87 46.4 M60 62 L52 73 L25.1 57.4 L33 46.4" />
		<g stroke="var(--idp-accent)"><path d="M96 14 L93 21 M104 21 L98 24 M103 31 L97 30" /></g>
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
		<path d="M38 48.9 L38 20 L82 20 L82 48.9" />
		<path d="M46 29 L74 29 M46 36 L66 36" />
		<path d="M38 34 L28 42 L28 80 Q28 84 32 84 L88 84 Q92 84 92 80 L92 42 L82 34" />
		<path d="M28 42 L60 64 L92 42" />
		<path d="M30 82 L50 57.1 M90 82 L70 57.1" />
		<g stroke="var(--idp-accent)"><path d="M93 10 L90 17 M101 17 L95 20 M100 27 L94 26" /></g>
	{:else if kind === 'door'}
		<path d="M38 14 L82 14 L82 86" />
		<path d="M38 14 L38 88 L62 94 L62 22 Z" />
		<circle cx="56" cy="56" r="1.8" />
		<g stroke="var(--idp-accent)"><path d="M90 36 L98 32 M91 50 L100 50 M90 64 L98 68" /></g>
	{:else if kind === 'hourglass'}
		<path d="M38 12 L82 12 M38 88 L82 88" />
		<path
			d="M44 12 L44 18 C44 34 56 42 56 50 C56 58 44 66 44 82 L44 88 M76 12 L76 18 C76 34 64 42 64 50 C64 58 76 66 76 82 L76 88"
		/>
		<g stroke="var(--idp-accent)">
			<path
				d="M49 32 L71 32 C67 39 61 43 60 47 C59 43 53 39 49 32 Z"
				fill="var(--idp-accent)"
				fill-opacity="0.25"
			/>
			<path d="M60 52 L60 70" stroke-dasharray="0.1 5" />
			<path
				d="M46.5 85.5 C48.5 77 54.5 72.5 60 72.5 C65.5 72.5 71.5 77 73.5 85.5 Z"
				fill="var(--idp-accent)"
				fill-opacity="0.25"
			/>
		</g>
	{:else if kind === 'search'}
		<circle cx="54" cy="46" r="22" />
		<path d="M70 62 L86 78" />
		<path d="M42 40 C43 35 47 31 52 30" />
		<g stroke="var(--idp-accent)"><path d="M88 18 L85 25 M96 24 L90 27" /></g>
	{:else if kind === 'wave'}
		<g transform="translate(22.88 13.88) scale(0.29)" stroke="none">
			<path
				d="M216.71,102,199.4,72a24,24,0,0,0-43.57,4.52L134.74,40a24,24,0,0,0-43.69,4.9A24,24,0,0,0,51.61,72l5.31,9.19a24,24,0,0,0-25.71,35.47l40,69.32a83.4,83.4,0,0,0,51,39.14,84.45,84.45,0,0,0,21.88,2.9,84,84,0,0,0,72.6-126Zm.67,61.67A76,76,0,0,1,78.16,182l-40-69.32a16,16,0,0,1,27.71-16L85.09,130A4,4,0,0,0,92,126L58.54,68A16,16,0,1,1,86.25,52l31.17,54a4,4,0,1,0,6.93-4L100.1,60a16,16,0,0,1,27.72-16l35,60.63a44,44,0,0,0-7.28,57.61,4,4,0,1,0,6.62-4.49,36,36,0,0,1,8.22-49,4,4,0,0,0,1.07-5.2L164.76,92a16,16,0,1,1,27.71-16l17.31,30A75.52,75.52,0,0,1,217.38,163.65Z"
				fill="var(--idp-ink-2)"
			/>
			<path
				d="M188.12,32.74A4,4,0,0,1,193,29.9,55.65,55.65,0,0,1,227.11,56l.33.58A4,4,0,0,1,226,62a4,4,0,0,1-5.47-1.46l-.33-.57A47.62,47.62,0,0,0,191,37.63,4,4,0,0,1,188.12,32.74ZM77.75,234.48A4,4,0,0,1,74.61,236a4,4,0,0,1-2.47-.86A115.55,115.55,0,0,1,43.53,202a4,4,0,1,1,6.92-4,107.72,107.72,0,0,0,26.64,30.86A4,4,0,0,1,77.75,234.48Z"
				fill="var(--idp-accent)"
			/>
		</g>
	{:else if kind === 'tangle'}
		<path
			d="M8 52 C20 50 26 34 34 38 C42 42 36 66 44 64 C52 62 52 30 62 36 C72 42 56 62 66 62 C76 62 74 46 68 46 C62 46 66 62 78 62 C88 62 92 60 100 58"
		/>
		<g stroke="var(--idp-accent)"><path d="M98 18 L95 26 M106 26 L99 29 M105 37 L98 36" /></g>
	{:else if kind === 'lock'}
		<rect x="40" y="46" width="40" height="34" rx="6" />
		<path d="M47 46 L47 36 C47 26 73 26 73 36 L73 46" />
		<path d="M60 58 L60 68" />
		<g stroke="var(--idp-accent)">
			<path d="M24 22 L30 30 M18 38 L27 39 M96 24 L90 31 M102 40 L93 40" />
		</g>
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
