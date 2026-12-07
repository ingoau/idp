<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import AuthShell from '#lib/components/AuthShell.svelte';
	import Button from '#lib/components/Button.svelte';
	import SignedInAs from '#lib/components/SignedInAs.svelte';
	let { data, form } = $props();
	const brand = $derived((page.data as { brand?: { name: string } }).brand?.name ?? 'idp');
	const up = $derived(data.upstream);
	const github = $derived(up.type === 'github');
	const who = $derived(data.login ? (github ? `@${data.login}` : data.login) : null);
	const appDoodle = $derived({
		kind: 'app-doodle' as const,
		icon: up.icon,
		title: up.name,
		doodle: 'question' as const
	});
	let busy = $state(false);
</script>

{#snippet otherAccount()}
	{#if github}
		<Button href="https://github.com/logout" variant="secondary" size="lg" block>
			Use a different GitHub account
		</Button>
	{/if}
{/snippet}

{#snippet askAdmin()}
	<p class="mt-6 text-center text-[0.8rem] text-muted">
		Think this is wrong? Ask whoever runs {brand}.
	</p>
{/snippet}

{#if data.kind === 'link' && data.linkFor}
	<AuthShell
		title="Link your {up.name}?"
		context={{
			kind: 'pair',
			label: 'Linking to',
			title: 'your account',
			icon: up.icon,
			user: data.linkFor.name,
			arrow: 'both'
		}}
	>
		{#snippet lead()}
			You’ll be able to sign in with {up.name}{#if who}&nbsp;<span class="font-semibold text-ink">
					{who}
				</span>{/if} next time.
			{#if data.groups.length}
				Your {github ? 'team membership' : 'groups'} will also keep
				{#each data.groups as g, i (g)}{#if i > 0}{i === data.groups.length - 1
							? ' and '
							: ', '}{/if}<span class="font-semibold text-ink">{g}</span>{/each}
				up to date.
			{/if}
		{/snippet}
		<form
			method="POST"
			action="?/link"
			class="flex flex-col items-center gap-3"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update();
					busy = false;
				};
			}}
		>
			{#if form?.error}<p class="w-full text-center text-sm text-danger" role="alert">
					{form.error}
				</p>{/if}
			<Button type="submit" variant="primary" size="lg" block loading={busy}>Link {up.name}</Button>
			<Button href={data.returnTo} variant="link">Cancel</Button>
		</form>
		{#snippet footer()}<SignedInAs username={data.linkFor!.username} />{/snippet}
	</AuthShell>
{:else if data.kind === 'denied'}
	<AuthShell title="{up.name} said yes, we said not yet" context={appDoodle}>
		{#snippet lead()}
			{#if who}
				You signed in to {up.name} as <span class="font-semibold text-ink">{who}</span>, but that
				account isn’t
				{github ? 'in an organisation or team that can sign in to' : 'one that can sign in to'}
				{brand}.
			{:else}
				You signed in to {up.name}, but that account can’t sign in to {brand}.
			{/if}
		{/snippet}
		<div class="flex flex-col gap-3">
			<Button href={data.tryAnother} variant="primary" size="lg" block>Try another way</Button>
			{@render otherAccount()}
		</div>
		{@render askAdmin()}
	</AuthShell>
{:else if data.kind === 'noaccount'}
	<AuthShell title="No account here yet" context={appDoodle}>
		{#snippet lead()}
			You signed in to {up.name}{#if who}&nbsp;as <span class="font-semibold text-ink">
					{who}
				</span>{/if}, but there’s no {brand}
			account for it. Ask whoever runs {brand} for an invite.
		{/snippet}
		<div class="flex flex-col gap-3">
			<Button href={data.tryAnother} variant="primary" size="lg" block>Try another way</Button>
			{@render otherAccount()}
		</div>
	</AuthShell>
{:else if data.kind === 'conflict'}
	<AuthShell title="That’s someone else’s account" context={appDoodle}>
		{#snippet lead()}
			{#if who}<span class="font-semibold text-ink">{who}</span>{:else}That {up.name} account{/if} belongs
			to a different {brand}
			account than the one you’re signed in to. Sign out first, then sign in with {up.name}.
		{/snippet}
		<div class="flex flex-col gap-3">
			<form method="POST" action="/signout">
				<Button type="submit" variant="primary" size="lg" block>Sign out</Button>
			</form>
			<Button href={data.returnTo} variant="secondary" size="lg" block>Go back</Button>
		</div>
		{@render askAdmin()}
	</AuthShell>
{:else if data.kind === 'linkfirst'}
	<AuthShell title="You already have an account" context={appDoodle}>
		{#snippet lead()}
			There’s already a {brand} account with this email. Sign in to it the usual way, then link {up.name}
			from your profile so you can use it next time.
		{/snippet}
		<Button href={data.tryAnother} variant="primary" size="lg" block>Sign in</Button>
	</AuthShell>
{:else if data.kind === 'disabled'}
	<AuthShell title="This account is turned off" context={appDoodle}>
		{#snippet lead()}The {brand} account linked to {who ?? `this ${up.name} account`} has been turned
			off. Ask whoever runs {brand} to turn it back on.{/snippet}
		<Button href={data.tryAnother} variant="secondary" size="lg" block>Back to sign-in</Button>
	</AuthShell>
{:else if data.kind === 'reconfirm'}
	<AuthShell title="Re-confirm with {up.name}" context={appDoodle}>
		{#snippet lead()}It’s been a while, so {brand} needs {up.name} to confirm who you are and which groups
			you’re in.{/snippet}
		<div class="flex flex-col gap-3">
			<Button href={data.retry} variant="primary" size="lg" block data-sveltekit-reload>
				Continue with {up.name}
			</Button>
			<form method="POST" action="/signout">
				<Button type="submit" variant="secondary" size="lg" block>Sign out</Button>
			</form>
		</div>
	</AuthShell>
{:else}
	<AuthShell title="That didn’t work" context={appDoodle}>
		{#snippet lead()}
			{brand} couldn’t finish signing you in with {up.name}. Try again in a moment.
			{#if data.ref}<br /><span class="text-sm text-muted">
					Reference <span class="font-mono">{data.ref}</span>
				</span>{/if}
		{/snippet}
		<div class="flex flex-col gap-3">
			<Button href={data.retry} variant="primary" size="lg" block data-sveltekit-reload>
				Try again
			</Button>
			<Button href={data.tryAnother} variant="secondary" size="lg" block>Try another way</Button>
		</div>
	</AuthShell>
{/if}
