// Shared admin UI state: the sudo ("Quick check") prompt, links shown once, the command
// palette, and `act()`, which posts to a form action and handles sudo + toasts.
import { deserialize } from '$app/forms';
import { goto, invalidateAll } from '$app/navigation';
import { page } from '$app/state';
import { zone } from '../portal/time.ts';
import { toast } from 'svelte-sonner';

export const ui = $state({
	palette: false,
	paletteQuery: '',
	shortcuts: false,
	invite: false,
	sudo: { open: false, reason: '', minutes: null as number | null },
	reveal: null as null | { title: string; body?: string; url: string; expiresAt?: number },
	/** Bumped when something on the page should focus its search box. */
	focusSearch: 0
});

let sudoResolve: ((ok: boolean) => void) | null = null;
/** What had focus when the check opened, so focus can go back there afterwards. */
let sudoReturn: HTMLElement | null = null;

/** The control that started an action: a menu item's own menu button, else the focused element. */
function trigger(): HTMLElement | null {
	if (typeof document === 'undefined') return null;
	const el = document.activeElement as HTMLElement | null;
	const menu = el?.closest<HTMLElement>('[role=menu]');
	if (menu?.id) {
		const opener = document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`);
		if (opener) return opener;
	}
	return el && el !== document.body ? el : null;
}

/** Put focus back on the control that opened the check (once the dialog and any re-render settle). */
export function returnSudoFocus() {
	const el = sudoReturn;
	sudoReturn = null;
	if (!el) return;
	setTimeout(() => {
		if (el.isConnected && document.activeElement !== el) el.focus();
	}, 0);
}

/** Ask for the passkey check. Resolves true once unlocked. */
export function askSudo(reason: string, minutes: number | null = null): Promise<boolean> {
	sudoResolve?.(false);
	sudoReturn = trigger();
	ui.sudo = { open: true, reason, minutes };
	return new Promise((r) => (sudoResolve = r));
}

export function finishSudo(ok: boolean) {
	ui.sudo = { ...ui.sudo, open: false };
	const r = sudoResolve;
	sudoResolve = null;
	r?.(ok);
}

type Field = string | number | boolean | null | undefined | string[];
type Data = Record<string, unknown> | undefined;

export interface ActOptions {
	/** Toast on success (or use the server's `message`). false = no toast. */
	success?: string | false;
	/** Apply the change locally; return an undo for when it fails. */
	optimistic?: () => void | (() => void);
	invalidate?: boolean;
	/** Show a returned `link` in the "shown once" dialog. */
	reveal?: boolean;
}

/** POST `fields` to a form action (e.g. `?/approve` or `/admin/people/x?/disable`). */
export async function act(
	action: string,
	fields: Record<string, Field> = {},
	opts: ActOptions = {}
): Promise<{ ok: boolean; data: Data }> {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) {
		if (v === undefined || v === null) continue;
		if (Array.isArray(v)) v.forEach((x) => body.append(k, x));
		else body.set(k, String(v));
	}
	const undo = opts.optimistic?.();
	const url = action.startsWith('?') ? `${location.pathname}${action}` : action;
	for (let attempt = 0; attempt < 3; attempt++) {
		let result;
		try {
			const res = await fetch(url, {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
			});
			result = deserialize(await res.text());
		} catch {
			undo?.();
			toast.error('Couldn’t reach the server. Try again.');
			return { ok: false, data: undefined };
		}
		if (result.type === 'failure' && (result.data as Data)?.sudo) {
			const ok = await askSudo(
				String((result.data as Data)?.reason ?? 'This is a sensitive action.')
			);
			if (ok) continue;
			undo?.();
			return { ok: false, data: undefined };
		}
		if (result.type === 'success') {
			const data = result.data as Data;
			if (opts.success !== false) {
				const msg = opts.success ?? (data?.message as string | undefined);
				if (msg) toast.success(msg);
			}
			if (opts.reveal !== false && data?.link) {
				const l = data.link as {
					url: string;
					title: string;
					email?: string | null;
					emailVerified?: boolean;
					emailed?: boolean;
					expiresAt: number;
					purpose?: string;
				};
				ui.reveal = {
					title: l.title,
					url: l.url,
					expiresAt: l.expiresAt,
					body: l.emailed
						? `We emailed ${l.email}. You can also send it yourself. You’ll only see it this once.`
						: l.email && l.emailVerified === false
							? 'No verified email on file — copy the link and send it yourself. You’ll only see it this once.'
							: l.email
								? 'Copy the link and send it yourself. You’ll only see it this once.'
								: 'No email on file — copy the link and send it yourself. You’ll only see it this once.'
				};
			}
			if (opts.invalidate !== false) {
				await invalidateAll();
				// Fresh data reflects the change; drop the override so later changes show.
				undo?.();
			}
			return { ok: true, data };
		}
		if (result.type === 'redirect') {
			await goto(result.location);
			return { ok: true, data: undefined };
		}
		undo?.();
		const msg =
			result.type === 'failure'
				? ((result.data as Data)?.message as string | undefined)
				: (result.error as { message?: string })?.message;
		toast.error(msg ?? 'That didn’t work.');
		return { ok: false, data: result.type === 'failure' ? (result.data as Data) : undefined };
	}
	return { ok: false, data: undefined };
}

/** True when a key event comes from something you type into. */
export function typing(e: KeyboardEvent): boolean {
	const t = e.target as HTMLElement | null;
	return !!t?.closest(
		'input,textarea,select,[contenteditable=true],[role=dialog],[role=menu],[role=listbox]'
	);
}

/** The viewer's time zone (idp_tz cookie via page data), so SSR and the browser agree. */
function viewerZone(): string | undefined {
	try {
		return zone((page.data as { tz?: string | null }).tz);
	} catch {
		return undefined; // outside rendering on the server
	}
}

export function ago(at: number | null | undefined, now = Date.now()): string {
	if (!at) return 'Never';
	const d = now - at;
	if (d < 60e3) return 'Just now';
	if (d < 3600e3) return `${Math.round(d / 60e3)} min ago`;
	if (d < 86400e3) return `${Math.round(d / 3600e3)} hours ago`;
	if (d < 2 * 86400e3) return 'Yesterday';
	if (d < 7 * 86400e3) return `${Math.round(d / 86400e3)} days ago`;
	if (d < 14 * 86400e3) return 'Last week';
	return new Date(at).toLocaleDateString(undefined, {
		day: 'numeric',
		month: 'short',
		timeZone: viewerZone()
	});
}

export function clock(at: number): string {
	const timeZone = viewerZone();
	const key = (t: number) =>
		new Intl.DateTimeFormat('en-CA', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		}).format(t);
	const now = Date.now();
	if (key(at) === key(now))
		return new Date(at).toLocaleTimeString(undefined, {
			hour: '2-digit',
			minute: '2-digit',
			hour12: false,
			timeZone
		});
	if (key(at) === key(now - 86400e3)) return 'Yesterday';
	return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone });
}
