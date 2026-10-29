// Call a SvelteKit form action from script (for flows that mix actions with passkey ceremonies).
import { deserialize } from '$app/forms';

export async function postAction<T = Record<string, unknown>>(
	action: string,
	data: Record<string, string | number | boolean | null | undefined> = {}
): Promise<{ ok: boolean; status: number; data: T }> {
	const fd = new FormData();
	for (const [k, v] of Object.entries(data))
		if (v !== undefined && v !== null) fd.set(k, String(v));
	const res = await fetch(
		`${location.pathname}?/${action}${location.search ? '&' + location.search.slice(1) : ''}`,
		{
			method: 'POST',
			body: fd,
			headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
		}
	);
	const r = deserialize(await res.text());
	if (r.type === 'success') return { ok: true, status: r.status, data: (r.data ?? {}) as T };
	if (r.type === 'failure') return { ok: false, status: r.status, data: (r.data ?? {}) as T };
	if (r.type === 'redirect') {
		location.href = r.location;
		return { ok: true, status: r.status, data: {} as T };
	}
	return { ok: false, status: 500, data: { error: 'Something went wrong. Try again.' } as T };
}
