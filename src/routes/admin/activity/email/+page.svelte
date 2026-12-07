<script lang="ts">
	import { ArrowLeft, Lock } from '@lucide/svelte';
	import Button from '#lib/components/Button.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import { act, ago, clock } from '#lib/components/admin/ui.svelte.ts';

	let { data } = $props();
	const total = $derived(Object.values(data.counts).reduce((a, b) => a + b, 0));
	const chips = $derived([
		{ value: '', label: 'All', n: total },
		{ value: 'failed', label: 'Failed', n: data.counts.failed ?? 0 },
		{
			value: 'pending',
			label: 'Waiting',
			n: (data.counts.pending ?? 0) + (data.counts.sending ?? 0)
		},
		{ value: 'sent', label: 'Sent', n: data.counts.sent ?? 0 },
		{ value: 'expired', label: 'Expired', n: data.counts.expired ?? 0 }
	]);
	const tone = (s: string) =>
		(s === 'sent' ? 'ok' : s === 'failed' ? 'danger' : s === 'expired' ? 'neutral' : 'warn') as
			'ok' | 'danger' | 'warn' | 'neutral';
	const LABELS: Record<string, string> = {
		'login-code': 'Sign-in code',
		'verify-email': 'Email confirmation code',
		invite: 'Invite',
		'setup-link': 'Setup link',
		reset: 'Password reset link',
		'join-request': 'Join request',
		'factor-added': 'New sign-in method notice',
		'help-request': 'Help request',
		'migration-reminder': 'Move reminder'
	};
	const time = (t: number) =>
		new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	const retry = (id: string) => act('/admin?/retryEmail', { id });
</script>

<svelte:head><title>Emails · Admin</title></svelte:head>

<a href="/admin/activity" class="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
	<ArrowLeft class="size-3.5" /> Activity
</a>
<h1 class="mt-1 text-[2rem] font-bold tracking-tight md:text-[2.1rem]">Emails</h1>
<p class="mt-1 text-sm text-muted">
	Mail is queued and sent in the background. If the mail server doesn’t answer, idp tries again with
	growing gaps for up to 24 hours. Codes and links that expire first are dropped. Messages with
	codes or links are never shown here, and are deleted once sent.
</p>

{#if !data.enabled}
	<section class="mt-6 rounded-card border border-dashed border-line px-5 py-5 text-sm text-ink-2">
		Email isn’t set up. Add an <code>smtp:</code> section to config.d to send sign-in codes, setup links
		and notices.
	</section>
{/if}

<section class="mt-6">
	<div class="flex flex-wrap gap-2">
		{#each chips as c (c.value)}
			<a
				href={c.value ? `?status=${c.value}` : '?'}
				data-sveltekit-replacestate
				data-sveltekit-noscroll
				class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium {data.status ===
				c.value
					? 'border-ink bg-ink text-page'
					: 'border-line bg-card text-ink-2 hover:border-faint'}"
			>
				{c.label} <span class="text-xs opacity-70">{c.n}</span>
			</a>
		{/each}
	</div>
	<div class="idp-card idp-list mt-4 overflow-hidden">
		{#each data.emails as m (m.id)}
			<div class="flex items-start gap-3 px-4 py-3.5 md:items-center md:px-5">
				<span class="w-14 shrink-0 pt-0.5 text-xs text-muted md:w-16 md:pt-0">
					{clock(m.createdAt)}
				</span>
				<div class="min-w-0 flex-1">
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-sm font-semibold">{LABELS[m.template] ?? m.template}</span>
						<Pill tone={tone(m.status)}>{m.status}</Pill>
						{#if m.sensitive}<span
								class="inline-flex items-center gap-1 text-xs text-faint"
								title="Contains a code or link: the message itself isn’t kept"
							>
								<Lock class="size-3" /> private
							</span>{/if}
					</div>
					<div class="mt-0.5 truncate text-xs text-muted">
						to {m.to}{#if m.subject}
							· {m.subject}{/if} · {m.attempts}
						{m.attempts === 1 ? 'attempt' : 'attempts'}
						{#if m.status === 'sent' && m.sentAt}
							· sent {ago(m.sentAt).toLowerCase()}{/if}
						{#if m.status === 'pending' && m.nextAttemptAt}
							· next try {m.nextAttemptAt <= Date.now() ? 'now' : time(m.nextAttemptAt)}{/if}
						{#if m.expiresAt && (m.status === 'pending' || m.status === 'sending')}
							· expires {time(m.expiresAt)}{/if}
					</div>
					{#if m.lastError && m.status !== 'sent'}
						<div class="mt-0.5 truncate font-mono text-xs text-danger">{m.lastError}</div>
					{/if}
				</div>
				{#if m.canRetry}<Button size="sm" class="shrink-0" onclick={() => retry(m.id)}>
						Retry
					</Button>{/if}
			</div>
		{:else}
			<div class="px-5 py-10 text-center text-sm text-muted">
				{data.status ? `No ${data.status} emails.` : 'No emails yet.'}
			</div>
		{/each}
	</div>
</section>
