<script lang="ts">
	import { page } from '$app/state';
	import { KeyRound, Check } from '@lucide/svelte';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import CopyField from '#lib/components/CopyField.svelte';
	import Divider from '#lib/components/Divider.svelte';
	import SignedInAs from '#lib/components/SignedInAs.svelte';
	import Oops from '#lib/components/wizard/Oops.svelte';
	import { postAction } from '#lib/components/wizard/postAction.ts';
	import { signInWithPasskey } from '#lib/passkey.ts';
	import { toast } from 'svelte-sonner';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let busy = $state(false);
	let err = $state<string | null>(null);

	/** Split the URI so the part that differs can be highlighted. */
	function parts(uri: string, same: boolean): [string, string, string] {
		try {
			const u = new URL(uri);
			if (!/^https?:$/.test(u.protocol)) return ['', uri, ''];
			if (same) return [u.origin, uri.slice(u.origin.length) || '/', ''];
			const pre = `${u.protocol}//`;
			return [pre, u.host, uri.slice(pre.length + u.host.length)];
		} catch {
			return ['', uri, ''];
		}
	}

	async function allow() {
		busy = true;
		err = null;
		try {
			let r = await postAction<{ sudo?: boolean; error?: string }>('allow');
			if (!r.ok && r.data.sudo) {
				await signInWithPasskey({ purpose: 'sudo', uv: 'required' });
				r = await postAction('allow');
			}
			if (!r.ok) err = r.data.error ?? 'That didn’t work. Try again.';
			else toast.success('Added. Taking you back…');
		} catch (e) {
			err = (e as Error).message;
		} finally {
			busy = false;
		}
	}
	async function copy(text: string) {
		await navigator.clipboard.writeText(text).then(
			() => toast.success('Copied'),
			() => toast.error('Couldn’t copy. Select it and copy by hand.')
		);
	}
</script>

{#if data.view === 'oops'}
	<Oops refCode={data.ref} app={data.app} activityHref={data.activity} />
{:else}
	{@const app = data.app!}
	{@const [pre, mid, post] = parts(data.uri, data.sameSite)}
	<AuthShell
		title={`${app.name} took a wrong turn`}
		context={{
			kind: 'app-doodle',
			doodle: 'tangle',
			title: app.name,
			icon: app.icon,
			iconUrl: app.iconUrl
		}}
		wide
	>
		{#snippet lead()}
			{#if data.sameSite}
				{app.name} asked to send you back to an address that isn’t on its list. You’re an admin, so here’s
				the detail.
			{:else}
				{app.name} asked to send you back to a different site from the one it’s set up for. That can mean
				a misconfigured app, or someone trying to grab a sign-in, so we won’t offer a one-click fix.
			{/if}
		{/snippet}
		<div class="idp-card idp-list text-[0.85rem]">
			<div class="px-4 py-3">
				<div class="text-xs text-muted">{app.name} asked to return to</div>
				<div class="mt-0.5 font-mono text-[0.8rem] break-all">
					{pre}<span class="rounded-sm bg-tint px-0.5 text-ink">{mid}</span>{post}
				</div>
			</div>
			<div class="px-4 py-3">
				<div class="text-xs text-muted">
					Allowed{#if data.source}&nbsp;in <code>{data.source}</code>{/if}
				</div>
				{#each data.allowed as u (u)}<div class="mt-0.5 font-mono text-[0.8rem] break-all">
						{u}
					</div>{:else}<div class="text-muted">Nothing yet</div>{/each}
			</div>
		</div>

		{#if data.fixed}
			<p class="mt-4 flex items-center gap-2 text-sm text-ink-2">
				<Check class="size-4 text-ok" strokeWidth={2.5} />It’s allowed now. Start the sign-in again
				from {app.name}.
			</p>
			<Button href={data.clientUrl ?? '/'} variant="primary" size="lg" block class="mt-4">
				Back to {app.name}
			</Button>
		{:else if data.sameSite}
			<p class="mt-4 text-sm text-ink-2">Same site, different path, so it’s safe to add.</p>
			{#if data.writable}
				<Button variant="primary" size="lg" block class="mt-4" loading={busy} onclick={allow}>
					{#snippet icon()}<KeyRound class="size-4" />{/snippet}
					Allow this address &amp; continue
				</Button>
				{#if err}<p class="mt-2 text-sm text-danger" role="alert">{err}</p>{/if}
				<Divider label="or run on the server" />
				<CopyField value={data.cli} size="sm" />
			{:else}
				<p class="mt-3 text-sm text-ink-2">Config is read-only here, so run this on the server:</p>
				<div class="mt-3"><CopyField value={data.cli} size="sm" /></div>
				<Divider label="or edit the file" />
				<div class="idp-card relative">
					<pre
						class="overflow-x-auto px-4 py-3 font-mono text-[0.75rem] leading-relaxed">{data.snippet}</pre>
					<button
						type="button"
						class="idp-link absolute top-2 right-3 text-xs"
						onclick={() => copy(data.snippet)}
					>
						Copy
					</button>
				</div>
			{/if}
		{:else}
			<p class="mt-4 text-sm text-ink-2">
				Usually {app.name}’s <span class="font-semibold">external address</span> setting is out of date.
				If this address really is right, add it in config:
			</p>
			<div class="mt-3"><CopyField value={data.cli} size="sm" /></div>
			<Button href="/" variant="primary" size="lg" block class="mt-5">Back to your apps</Button>
		{/if}
		{#snippet footer()}
			<a class="idp-link" href={data.activity}>View in Activity</a> · <code>{data.ref}</code> ·
			{#if page.data.me}<SignedInAs
					username={page.data.me.username}
					admin={page.data.me.admin}
				/>{/if}
		{/snippet}
	</AuthShell>
{/if}
