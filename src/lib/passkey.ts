// Browser side of passkey ceremonies.
import {
	startAuthentication,
	startRegistration,
	browserSupportsWebAuthn,
	browserSupportsWebAuthnAutofill,
	WebAuthnAbortService
} from '@simplewebauthn/browser';

async function api(body: object) {
	const res = await fetch('/api/webauthn', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data?.message ?? 'That didn’t work. Try again.');
	return data;
}

function friendly(e: unknown): Error {
	const err = e as Error & { name?: string; code?: string };
	if (err?.name === 'NotAllowedError' || err?.name === 'AbortError')
		return new Error('Cancelled. Try again when you’re ready.');
	if (err?.name === 'InvalidStateError')
		return new Error(
			'This device already has a passkey for your account. Use your phone or a security key instead.'
		);
	return err instanceof Error ? err : new Error(String(e));
}

export function supported() {
	return typeof window !== 'undefined' && browserSupportsWebAuthn();
}

export async function signInWithPasskey(
	opts: {
		purpose?: 'signin' | 'stepup' | 'sudo';
		uv?: 'required' | 'preferred';
		autofill?: boolean;
	} = {}
) {
	const purpose = opts.purpose ?? 'signin';
	try {
		const options = await api({ action: 'auth-options', purpose, uv: opts.uv });
		const response = await startAuthentication({
			optionsJSON: options,
			useBrowserAutofill: !!opts.autofill
		});
		return await api({ action: 'auth-verify', purpose, response });
	} catch (e) {
		throw friendly(e);
	}
}

/** Conditional UI: passkeys offered in the username field's autofill. */
export async function startAutofill(onSignedIn: () => void) {
	if (!(await browserSupportsWebAuthnAutofill())) return;
	try {
		await signInWithPasskey({ autofill: true });
		onSignedIn();
	} catch {
		/* the user picked something else, or cancelled */
	}
}

export function cancelAutofill() {
	WebAuthnAbortService.cancelCeremony();
}

export async function createPasskey(opts: { name?: string; uv?: 'required' | 'preferred' } = {}) {
	try {
		WebAuthnAbortService.cancelCeremony();
		const options = await api({ action: 'register-options', uv: opts.uv });
		const response = await startRegistration({ optionsJSON: options });
		return (await api({ action: 'register-verify', response, name: opts.name })) as {
			ok: true;
			id: string;
			name: string;
			synced: boolean;
			provider: string | null;
		};
	} catch (e) {
		throw friendly(e);
	}
}
