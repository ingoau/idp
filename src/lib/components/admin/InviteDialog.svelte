<!-- "Invite someone", then "Mia's invited" with the setup link shown once. -->
<script lang="ts">
	import { EMAIL_HINT, USERNAME_HINT } from '#lib/components/wizard/text.ts';
	import { Dialog } from 'bits-ui';
	import { Check } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import { ui, act } from './ui.svelte.ts';

	let {
		groups,
		preset = []
	}: { groups: { key: string; description: string | null }[]; preset?: string[] } = $props();

	type Invited = {
		id: string;
		url: string;
		expiresAt: number;
		emailed: boolean;
		username: string;
		name: string;
		email: string | null;
		groups: string[];
		level: string;
		because: string | null;
	};
	let username = $state('');
	let name = $state('');
	let email = $state('');
	let chosen = $state<string[]>([]);
	let busy = $state(false);
	let error = $state('');
	let done = $state<Invited | null>(null);
	let touchedUser = $state(false);

	$effect(() => {
		if (ui.invite && !done && !username && !name) chosen = [...preset];
	});
	// Suggest a username from the first name until it's edited by hand.
	$effect(() => {
		if (!touchedUser)
			username =
				name
					.trim()
					.split(/\s+/)[0]
					?.toLowerCase()
					.replace(/[^a-z0-9._-]/g, '') ?? '';
	});

	function reset() {
		username = name = email = error = '';
		chosen = [...preset];
		done = null;
		touchedUser = false;
	}
	function toggle(k: string) {
		chosen = chosen.includes(k) ? chosen.filter((x) => x !== k) : [...chosen, k];
	}
	async function submit(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		error = '';
		const r = await act(
			'/admin?/invite',
			{ username, name, email, groups: chosen },
			{ success: false }
		);
		busy = false;
		if (r.ok && r.data?.invited) done = r.data.invited as Invited;
		else if (r.data?.message) error = String(r.data.message);
	}
	const setsUp = (l: string) =>
		l === 'strong'
			? 'a passkey'
			: l === 'mfa'
				? 'a passkey or password + app'
				: 'a passkey or password';
	const days = (at: number) => Math.round((at - Date.now()) / 86400e3);
</script>

<Dialog.Root
	bind:open={ui.invite}
	onOpenChange={(o) => {
		if (!o) setTimeout(reset, 200);
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="idp-overlay fixed inset-0 z-40 bg-black/25" />
		<Dialog.Content
			class="idp-dialog fixed top-1/2 left-1/2 z-50 max-h-[92vh] w-[min(480px,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[20px] border border-line bg-card p-6 shadow-2xl"
		>
			{#if done}
				<Dialog.Title class="idp-script text-[2.1rem]">
					{done.name.split(' ')[0]}’s invited
				</Dialog.Title>
				<Dialog.Description class="mt-1 text-sm leading-relaxed text-ink-2">
					{done.emailed
						? `We emailed ${done.email} a setup link. You can also send it yourself.`
						: 'Send them this setup link.'} You’ll only see it this once.
				</Dialog.Description>
				<div class="mt-5"><CopyField value={done.url} size="sm" /></div>
				<dl
					class="mt-5 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 rounded-[12px] bg-field/60 px-4 py-3 text-sm"
				>
					<dt class="text-muted">Username</dt>
					<dd>{done.username}</dd>
					<dt class="text-muted">Groups</dt>
					<dd>{done.groups.join(', ') || '—'}</dd>
					<dt class="text-muted">Link expires</dt>
					<dd>in {days(done.expiresAt)} days, or once used</dd>
					<dt class="text-muted">They’ll set up</dt>
					<dd>
						{setsUp(done.level)}{done.because && done.level !== 'basic'
							? ` (${done.because} needs ${done.level})`
							: ''}
					</dd>
				</dl>
				<div class="mt-5 flex justify-end gap-2">
					<Button onclick={reset}>Invite another</Button>
					<Button variant="primary" onclick={() => (ui.invite = false)}>Done</Button>
				</div>
			{:else}
				<Dialog.Title class="idp-script text-[2.1rem]">Invite someone</Dialog.Title>
				<Dialog.Description class="mt-1 text-sm text-ink-2">
					They get a one-time link to set up a passkey or password.
				</Dialog.Description>
				<form class="mt-5 space-y-4" onsubmit={submit}>
					<div>
						<label class="idp-label" for="inv-name">Name</label>
						<input
							id="inv-name"
							class="idp-input"
							bind:value={name}
							placeholder="Mia Kowalski"
							autocomplete="off"
							required
						/>
					</div>
					<div>
						<label class="idp-label" for="inv-user">Username</label>
						<input
							id="inv-user"
							class="idp-input font-mono"
							bind:value={username}
							oninput={() => (touchedUser = true)}
							placeholder="mia"
							autocomplete="off"
							autocapitalize="off"
							spellcheck="false"
							required
							aria-describedby="inv-user-hint"
						/>
						<p id="inv-user-hint" class="idp-hint">{USERNAME_HINT}</p>
					</div>
					<div>
						<label class="idp-label" for="inv-email">Email</label>
						<input
							id="inv-email"
							class="idp-input"
							type="email"
							bind:value={email}
							placeholder="mia@example.com"
							autocomplete="off"
							aria-describedby="inv-email-hint"
						/>
						<p id="inv-email-hint" class="idp-hint">{EMAIL_HINT}</p>
					</div>
					<fieldset>
						<legend class="idp-label">Groups</legend>
						<div class="flex flex-wrap gap-2">
							{#each groups as g (g.key)}
								<button
									type="button"
									aria-pressed={chosen.includes(g.key)}
									title={g.description ?? undefined}
									onclick={() => toggle(g.key)}
									class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.8rem] font-medium transition-colors {chosen.includes(
										g.key
									)
										? 'border-ink bg-ink text-page'
										: 'border-line bg-card text-ink-2 hover:border-faint'}"
								>
									{#if chosen.includes(g.key)}<Check class="size-3.5" />{/if}{g.key}
								</button>
							{/each}
						</div>
					</fieldset>
					{#if error}<p class="text-sm text-danger">{error}</p>{/if}
					<div class="flex justify-end gap-2 pt-1">
						<Button onclick={() => (ui.invite = false)}>Cancel</Button>
						<Button variant="primary" type="submit" loading={busy}>Invite</Button>
					</div>
				</form>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
