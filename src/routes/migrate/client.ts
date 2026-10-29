// Browser side of the migration passkey ceremonies.
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

async function api(body: object) {
	const res = await fetch('/migrate/webauthn', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data?.message ?? 'That didn’t work. Try again.');
	return data;
}

function friendly(e: unknown): Error {
	const err = e as Error & { name?: string };
	if (err?.name === 'NotAllowedError' || err?.name === 'AbortError')
		return new Error('Cancelled. Try again when you’re ready.');
	if (err?.name === 'InvalidStateError')
		return new Error('This device already has a passkey for the new address.');
	return err instanceof Error ? err : new Error(String(e));
}

export async function createNewHostPasskey(): Promise<{ name: string }> {
	try {
		const options = await api({ action: 'register-options' });
		return await api({
			action: 'register-verify',
			response: await startRegistration({ optionsJSON: options })
		});
	} catch (e) {
		throw friendly(e);
	}
}

export async function signInOnOldHost(): Promise<void> {
	try {
		const options = await api({ action: 'auth-options' });
		await api({
			action: 'auth-verify',
			response: await startAuthentication({ optionsJSON: options })
		});
	} catch (e) {
		throw friendly(e);
	}
}
