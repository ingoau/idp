// Portal side of the sudo window: a manager changing an admin group gets the same passkey
// "Quick check" as admins, then the form is sent again.
import { askSudo } from '../admin/ui.svelte.ts';

type Result = { type: string; data?: Record<string, unknown> };

/** If the action asked for sudo, prompt and resubmit the form. Returns true when handled. */
export function sudoRetry(result: Result, form: HTMLFormElement, submitter?: HTMLElement | null) {
	const d = result.type === 'failure' ? result.data : undefined;
	if (!d?.sudo) return false;
	void askSudo(String(d.error ?? 'This is a sensitive action.'), Number(d.minutes) || null).then(
		(ok) => {
			if (ok) form.requestSubmit(submitter instanceof HTMLButtonElement ? submitter : undefined);
		}
	);
	return true;
}
