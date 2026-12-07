<script lang="ts">
	import { enhance, deserialize, type SubmitFunction } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import Avatar from '#lib/components/Avatar.svelte';
	import Button from '#lib/components/Button.svelte';
	import Pill from '#lib/components/Pill.svelte';
	import CodeInput from '#lib/components/CodeInput.svelte';
	import GithubIcon from '#lib/components/GithubIcon.svelte';
	import Section from '#lib/components/portal/Section.svelte';
	import { times } from '#lib/components/portal/time.ts';
	import { GraduationCap } from '@lucide/svelte';

	let { data, form } = $props();
	const t = $derived(times(data.tz));

	let saving = $state(false);
	let uploading = $state(false);
	let fileInput = $state<HTMLInputElement>();
	let code = $state('');
	/** What's typed in the email field, while it differs from the saved one. */
	let emailDraft = $state<string | null>(null);
	const emailUnchanged = $derived(
		emailDraft === null || emailDraft.trim() === (data.profile.email ?? '')
	);
	let pendingEmail = $state<string | null>(null);
	let cancelledPending = $state(false);
	const pending = $derived(cancelledPending ? null : (pendingEmail ?? data.pendingEmail));
	const err = $derived(
		form as { field?: string; error?: string; codeError?: string; deleteError?: string } | null
	);
	const [firstAttr, ...moreAttrs] = $derived(data.editable);

	const save: SubmitFunction = () => {
		saving = true;
		return async ({ result, update }) => {
			saving = false;
			await update({ reset: false });
			if (result.type === 'success') {
				emailDraft = null;
				const d = result.data as { emailPending?: string | null; emailSaved?: boolean };
				if (d.emailPending) {
					pendingEmail = d.emailPending;
					cancelledPending = false;
					toast(`We sent a code to ${d.emailPending}`);
				} else toast.success('Saved');
			}
		};
	};

	const verify: SubmitFunction = () => {
		return async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') {
				pendingEmail = null;
				code = '';
				toast.success('Email confirmed');
			}
		};
	};

	const plain: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'failure' && (result.data as { error?: string })?.error)
				toast.error((result.data as { error: string }).error);
			else if (result.type === 'success') {
				const d = result.data as { emailPending?: string; cancelled?: boolean; unlinked?: string };
				if (d.emailPending) toast(`We sent a code to ${d.emailPending}`);
				if (d.cancelled) {
					cancelledPending = true;
					pendingEmail = null;
				}
				if (d.unlinked) toast('Unlinked');
			}
		};

	/** Square-crop and shrink to 256px in the browser, so only a small image is uploaded. */
	async function pickPhoto(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		uploading = true;
		try {
			const bmp = await createImageBitmap(file);
			const side = Math.min(bmp.width, bmp.height);
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 256;
			const ctx = canvas.getContext('2d')!;
			ctx.imageSmoothingQuality = 'high';
			ctx.drawImage(
				bmp,
				(bmp.width - side) / 2,
				(bmp.height - side) / 2,
				side,
				side,
				0,
				0,
				256,
				256
			);
			let url = canvas.toDataURL('image/webp', 0.85);
			if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', 0.85);
			await upload(url);
		} catch {
			toast.error('That photo didn’t work. Try a JPEG or PNG.');
		} finally {
			uploading = false;
			if (fileInput) fileInput.value = '';
		}
	}

	async function upload(url: string) {
		const body = new FormData();
		body.set('avatar', url);
		const res = await fetch('?/avatar', {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const r = deserialize(await res.text());
		if (r.type === 'success') {
			toast.success(url ? 'Photo updated' : 'Photo removed');
			await invalidateAll();
		} else
			toast.error(
				(r.type === 'failure' && (r.data?.error as string)) || 'That didn’t work. Try again.'
			);
	}
</script>

<svelte:head><title>Profile · {data.brand.name}</title></svelte:head>

{#snippet attrField(a: (typeof data.editable)[number])}
	<div>
		<label class="idp-label" for="attr-{a.key}">{a.label}</label>
		{#if a.type === 'bool'}
			<label class="flex h-[46px] items-center gap-2.5 text-sm">
				<input
					id="attr-{a.key}"
					type="checkbox"
					name="attr.{a.key}"
					checked={a.value === true}
					class="size-4 accent-[var(--idp-ink)]"
				/> Yes
			</label>
		{:else if a.type === 'enum'}
			<select id="attr-{a.key}" name="attr.{a.key}" class="idp-input">
				<option value="">Not set</option>
				{#each a.values as v (v)}<option value={v} selected={a.value === v}>{v}</option>{/each}
			</select>
		{:else}
			<input
				id="attr-{a.key}"
				name="attr.{a.key}"
				class="idp-input"
				inputmode={a.type === 'int' ? 'numeric' : undefined}
				value={Array.isArray(a.value) ? a.value.join(', ') : (a.value ?? '')}
				placeholder={a.type === 'list' ? 'Separate with commas' : 'Optional'}
			/>
		{/if}
	</div>
{/snippet}

<div class="max-w-[640px]">
	<h1 class="mb-8 text-[1.9rem] font-bold tracking-tight">Profile</h1>

	<div class="idp-card p-5 sm:p-6">
		<div class="flex items-center gap-4">
			<Avatar name={data.profile.name} src={data.profile.avatar} size={56} neutral />
			<input
				bind:this={fileInput}
				type="file"
				accept="image/*"
				class="hidden"
				onchange={pickPhoto}
			/>
			<Button size="sm" loading={uploading} onclick={() => fileInput?.click()}>
				{data.profile.avatar ? 'Change photo' : 'Add a photo'}
			</Button>
			{#if data.profile.avatar}<button
					class="text-sm text-muted hover:text-ink"
					onclick={() => upload('')}
				>
					Remove
				</button>{/if}
		</div>

		<form method="POST" action="?/save" use:enhance={save} class="mt-6">
			<div class="grid gap-x-5 gap-y-4 sm:grid-cols-2">
				<div>
					<label class="idp-label" for="name">Display name</label>
					<input
						id="name"
						name="name"
						class="idp-input"
						value={data.profile.name}
						autocomplete="name"
						required
						aria-invalid={err?.field === 'name'}
					/>
					{#if err?.field === 'name'}<p class="mt-1.5 text-xs text-danger">{err.error}</p>{/if}
				</div>
				{#if firstAttr}{@render attrField(firstAttr)}{/if}
				<div>
					<label class="idp-label" for="username">Username</label>
					<input id="username" class="idp-input" value={data.profile.username} readonly />
					<p class="idp-hint">Ask an admin to change this</p>
				</div>
				<div>
					<label class="idp-label" for="email">Email</label>
					<div class="relative">
						<input
							id="email"
							name="email"
							type="email"
							class="idp-input !pr-24"
							value={data.profile.email ?? ''}
							placeholder="Optional"
							readonly={!data.emailEditable}
							autocomplete="email"
							aria-invalid={err?.field === 'email'}
							aria-describedby={data.emailEditable && err?.field !== 'email'
								? 'email-hint'
								: undefined}
							oninput={(e) => (emailDraft = e.currentTarget.value)}
						/>
						{#if data.profile.email && emailUnchanged}
							<span class="absolute top-1/2 right-3 -translate-y-1/2">
								{#if data.profile.emailVerified}<Pill tone="ok">Verified</Pill>{:else}<Pill
										tone="warn"
									>
										Not verified
									</Pill>{/if}
							</span>
						{/if}
					</div>
					{#if err?.field === 'email'}<p class="mt-1.5 text-xs text-danger">{err.error}</p>
					{:else if !data.emailEditable}<p class="idp-hint">Ask an admin to change this</p>
					{:else if data.profile.email && !data.profile.emailVerified && data.smtp && !pending}
						<p class="idp-hint">
							<button
								type="submit"
								formaction="?/sendCode"
								class="font-semibold text-ink hover:underline"
							>
								Send a code
							</button> to confirm it’s yours
						</p>
						<span id="email-hint" hidden>For sign-in codes, resets and notices.</span>
					{:else}<p id="email-hint" class="idp-hint">
							For sign-in codes, resets and notices. Optional.
						</p>
					{/if}
				</div>
				{#each moreAttrs as a (a.key)}{@render attrField(a)}{/each}
			</div>
			{#if err?.error && !err.field}<p class="mt-4 text-sm text-danger" role="alert">
					{err.error}
				</p>{/if}
			<div class="mt-6">
				<Button type="submit" variant="primary" loading={saving}>Save changes</Button>
			</div>
		</form>

		{#if pending}
			<div class="mt-6 rounded-[12px] border border-line bg-field/50 p-4">
				<p class="text-sm text-ink-2">
					We sent a 6-digit code to <span class="font-semibold text-ink">{pending}</span>. Enter it
					to switch your email.
				</p>
				<form
					method="POST"
					action="?/verify"
					use:enhance={verify}
					class="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center"
				>
					<CodeInput
						bind:value={code}
						invalid={!!err?.codeError}
						class=""
						label="6-digit code from the email"
						describedby={err?.codeError ? 'email-code-error' : undefined}
					/>
					<Button type="submit" variant="primary" disabled={code.length !== 6}>Confirm</Button>
				</form>
				{#if err?.codeError}<p id="email-code-error" class="mt-2 text-sm text-danger" role="alert">
						{err.codeError}
					</p>{/if}
				<div class="mt-3 flex gap-4 text-xs">
					<form method="POST" action="?/sendCode" use:enhance={plain}>
						<button class="text-muted hover:text-ink hover:underline">Send another code</button>
					</form>
					<form method="POST" action="?/cancelEmail" use:enhance={plain}>
						<button class="text-muted hover:text-ink hover:underline">Keep my old email</button>
					</form>
				</div>
			</div>
		{/if}
	</div>

	{#if data.setByAdmins.length}
		<Section title="Set by your admins">
			<div class="idp-card idp-list">
				{#each data.setByAdmins as a (a.key)}
					<div class="flex items-center justify-between gap-4 px-4 py-3 text-sm">
						<span class="font-medium">{a.label}</span>
						<span class="text-right text-ink-2">{a.value}</span>
					</div>
				{/each}
			</div>
		</Section>
	{/if}

	{#if data.upstreams.length}
		<Section title="Linked accounts">
			<div class="idp-card idp-list">
				{#each data.upstreams as u (u.key)}
					<div class="flex items-center gap-3 px-4 py-3.5">
						<span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-field">
							{#if u.type === 'github'}<GithubIcon class="size-4" />{:else}<GraduationCap
									class="size-4"
								/>{/if}
						</span>
						<div class="min-w-0 flex-1">
							<div class="text-sm font-semibold">{u.name}</div>
							<div class="text-xs text-muted">
								{#if u.linked}
									{[
										u.linked.login
											? `Connected as ${u.type === 'github' ? '@' : ''}${u.linked.login}`
											: `Linked ${t.day(u.linked.at)}`,
										u.syncs.length ? `syncs ${u.syncs.join(', ')}` : null
									]
										.filter(Boolean)
										.join(' · ')}
								{:else}Not linked{/if}
							</div>
						</div>
						{#if u.linked}
							<form method="POST" action="?/unlink" use:enhance={plain}>
								<input type="hidden" name="upstream" value={u.key} />
								<Button type="submit" size="sm">Unlink</Button>
							</form>
						{:else}
							<Button
								size="sm"
								href="/upstream/{u.key}/start?link=1&return_to=/profile"
								data-sveltekit-reload
							>
								Link
							</Button>
						{/if}
					</div>
				{/each}
			</div>
		</Section>
	{/if}

	{#if data.selfDelete}
		<Section title="Delete your account" id="delete">
			<div class="idp-card p-5">
				<p class="text-sm text-ink-2">
					This removes your account, your passkeys and your group memberships. Apps you use keep
					whatever they stored themselves. It can’t be undone.
				</p>
				{#if data.selfDelete.fresh}
					<form method="POST" action="?/delete" class="mt-4 flex flex-col gap-3 sm:flex-row">
						<input
							name="confirm"
							class="idp-input sm:max-w-[260px]"
							placeholder="Type {data.profile.username} to confirm"
							autocomplete="off"
							aria-label="Type your username to confirm"
						/>
						<Button type="submit" variant="danger">Delete my account</Button>
					</form>
					{#if err?.deleteError}<p class="mt-2 text-sm text-danger" role="alert">
							{err.deleteError}
						</p>{/if}
				{:else}
					<div class="mt-4">
						<Button
							variant="danger"
							href="/signin?return_to={encodeURIComponent('/profile#delete')}&level=strong"
							data-sveltekit-reload
						>
							Confirm it’s you to continue
						</Button>
					</div>
				{/if}
			</div>
		</Section>
	{/if}
</div>
