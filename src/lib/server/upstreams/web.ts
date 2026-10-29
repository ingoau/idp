// Signed, short-lived cookies that carry an upstream round trip (state, nonce, PKCE
// verifier, where to go next) and its outcome for the result page.
import type { Runtime } from '../runtime.ts';
import { signToken, verifyToken } from '../crypto.ts';

/** The subset of SvelteKit's `Cookies` used here (keeps this module framework-free). */
export interface CookieJar {
	get(name: string): string | undefined;
	set(
		name: string,
		value: string,
		opts: {
			path: string;
			httpOnly?: boolean;
			sameSite?: 'lax' | 'strict' | 'none';
			secure?: boolean;
			maxAge?: number;
		}
	): void;
	delete(name: string, opts: { path: string }): void;
}

const FLOW_COOKIE = 'idp_upstream';
const RESULT_COOKIE = 'idp_upstream_result';
const FLOW_TTL = 10 * 60e3;
const RESULT_TTL = 15 * 60e3;

export interface FlowState {
	k: string;
	state: string;
	nonce: string;
	verifier: string;
	/** Validated return_to. */
	r: string;
	link: boolean;
	resync: boolean;
	/** Who was signed in when the round trip started (link mode). */
	uid: string | null;
}

export type ResultKind =
	'denied' | 'noaccount' | 'conflict' | 'disabled' | 'reconfirm' | 'error' | 'link' | 'linkfirst';

export interface ResultState {
	k: string;
	kind: ResultKind;
	r: string;
	login: string | null;
	ref?: string;
	/** link: the identity to link and the groups it will sync. */
	link?: {
		subject: string;
		login: string | null;
		email: string | null;
		name: string | null;
		groups: string[];
		uid: string;
	};
}

function opts(rt: Runtime, ttl: number) {
	return {
		path: '/upstream',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: rt.config.url.startsWith('https://'),
		maxAge: Math.floor(ttl / 1000)
	};
}

export function setFlow(rt: Runtime, cookies: CookieJar, s: FlowState) {
	cookies.set(FLOW_COOKIE, signToken(rt.keys, 'upstream-flow', s, FLOW_TTL), opts(rt, FLOW_TTL));
}

/** Read and clear the round-trip cookie (single use). */
export function takeFlow(rt: Runtime, cookies: CookieJar): FlowState | null {
	const t = cookies.get(FLOW_COOKIE);
	cookies.delete(FLOW_COOKIE, { path: '/upstream' });
	return t ? verifyToken<FlowState>(rt.keys, 'upstream-flow', t) : null;
}

export function setResult(rt: Runtime, cookies: CookieJar, s: ResultState) {
	cookies.set(
		RESULT_COOKIE,
		signToken(rt.keys, 'upstream-result', s, RESULT_TTL),
		opts(rt, RESULT_TTL)
	);
}

export function readResult(rt: Runtime, cookies: CookieJar): ResultState | null {
	const t = cookies.get(RESULT_COOKIE);
	return t ? verifyToken<ResultState>(rt.keys, 'upstream-result', t) : null;
}

export function clearResult(cookies: CookieJar) {
	cookies.delete(RESULT_COOKIE, { path: '/upstream' });
}

/** "Try another way": back into whichever sign-in the round trip came from. */
export function tryAnotherWay(returnTo: string): string {
	if (
		returnTo.startsWith('/interaction/') ||
		returnTo.startsWith('/fa/') ||
		returnTo.startsWith('/signin')
	)
		return returnTo;
	return `/signin?return_to=${encodeURIComponent(returnTo)}`;
}
