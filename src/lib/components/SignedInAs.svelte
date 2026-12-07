<script lang="ts">
	let {
		username,
		signOut = true,
		admin = false
	}: { username: string; signOut?: boolean; admin?: boolean } = $props();
</script>

Signed in as <span class="font-semibold text-ink-2">
	<span aria-hidden="true">@</span>{username}
</span>{#if admin}<span class="ml-1.5 rounded-md bg-field px-1.5 py-0.5 text-[0.7rem] text-ink-2">
		admin
	</span>{/if}
· Not you?
{#if signOut}<form method="POST" action="/signout" class="inline">
		<button class="idp-link -my-2 inline-block min-h-6 py-2 underline-offset-2 hover:underline">
			Sign out
		</button>
	</form>{/if}
