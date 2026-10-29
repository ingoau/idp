// Sign-in, step-up, enrolment and consent: the load and form actions shared by
// /interaction/[uid], /signin and /fa/start.
import { fail, redirect, type Cookies, type RequestEvent } from '@sveltejs/kit';
import type { Runtime } from '../runtime.ts';
import {
	createSession,
	addFactors,
	sessionCookieName,
	revokeSession,
	loadSession
} from '../auth/sessions.ts';
import {
	findUserByLogin,
	getUser,
	userGroups,
	managersOf,
	adminUsers
} from '../services/directory.ts';
import {
	verifyPassword,
	verifyUserTotp,
	useRecoveryCode,
	createEmailCode,
	verifyEmailCode,
	maskEmail,
	lastEmailCodeAt,
	recoveryStatus
} from '../auth/factors.ts';
import {
	check,
	reserve,
	failReserved,
	succeed,
	formatWait,
	FREE_TRIES
} from '../auth/ratelimit.ts';
import { signToken, verifyToken, randomId } from '../crypto.ts';
import { audit } from '../services/audit.ts';
import { sendMail } from '../services/email.ts';
import type { FactorUse } from '../auth/levels.ts';
import { nextStep, requestedScopes, targetOf, type Continuation, type Step } from './flow.ts';
import { finish, saveConsent } from './finish.ts';
import { signins } from '../metrics.ts';

const LOGIN_COOKIE = 'idp_login';

/** The current flow page without the action key (`&/password`) or stage. */
function here(event: RequestEvent): string {
	const q = new URLSearchParams(event.url.search);
	for (const k of [...q.keys()]) if (k.startsWith('/') || k === 'stage') q.delete(k);
	const s = q.toString();
	return event.url.pathname + (s ? `?${s}` : '');
}

/** The username typed at step 1. Only the login: who it is stays server-side (no user id in
 * a readable cookie), resolved again on every request. */
interface PendingLogin {
	login: string;
}

/** The account a pending login names (enabled ones only). */
async function pendingUser(rt: Runtime, p: PendingLogin | null) {
	if (!p?.login) return undefined;
	const u = await findUserByLogin(rt, p.login);
	return u && !u.disabled_at ? u : undefined;
}

function emailLoginAllowed(rt: Runtime) {
	const c = rt.config;
	return !!c.smtp && c.auth.emailOtp.login && !c.auth.passkeysOnly;
}

export function setSessionCookie(rt: Runtime, cookies: Cookies, token: string, remember: boolean) {
	cookies.set(sessionCookieName(rt), token, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: rt.config.url.startsWith('https://'),
		maxAge: remember ? Math.floor(rt.config.sessions.absoluteMs / 1000) : undefined
	});
}

function pending(rt: Runtime, cookies: Cookies): PendingLogin | null {
	const t = cookies.get(LOGIN_COOKIE);
	const p = t ? verifyToken<PendingLogin>(rt.keys, 'login', t) : null;
	return p && typeof p.login === 'string' ? { login: p.login } : null;
}

function setPending(rt: Runtime, cookies: Cookies, p: PendingLogin | null) {
	if (!p) cookies.delete(LOGIN_COOKIE, { path: '/' });
	else
		cookies.set(LOGIN_COOKIE, signToken(rt.keys, 'login', p, 30 * 60e3), {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: rt.config.url.startsWith('https://')
		});
}

export interface AppView {
	key: string;
	name: string;
	icon: string;
	iconUrl?: string;
	host?: string | null;
}

export interface FlowData {
	step: Step['kind'];
	stage:
		| 'start'
		| 'password'
		| 'email'
		| 'recovery'
		| 'wait'
		| 'stepup'
		| 'enrol'
		| 'noaccess'
		| 'consent'
		| 'resync';
	app: AppView | null;
	verb: 'Signing in to';
	user: { username: string; name: string; firstName: string } | null;
	login: string | null;
	methods: {
		password: boolean;
		email: boolean;
		recovery: boolean;
		passkey: boolean;
		upstreams: string[];
	};
	upstreams: { key: string; name: string; type: string; icon?: string }[];
	passkeysOnly: boolean;
	emailMasked: string | null;
	resendIn: number;
	waitMs: number;
	stepup: Extract<Step, { kind: 'stepup' }>['info'] | null;
	enrol: {
		required: string;
		because: string | null;
		daysLeft: number;
		mandatory: boolean;
		forTarget: boolean;
		inline: boolean;
		needsMfaFirst: boolean;
	} | null;
	consent: Extract<Step, { kind: 'consent' }>['info'] | null;
	resync: { upstream: string; name: string } | null;
	canCreateAccounts: boolean;
	isAdmin: boolean;
	abortable: boolean;
}

function appView(rt: Runtime, cont: Continuation): AppView | null {
	const t = targetOf(rt, cont);
	if (!t.app) return null;
	let host: string | null = null;
	try {
		host = t.app.url ? new URL(t.app.url).host : null;
	} catch {
		/* none */
	}
	return { key: t.app.key, name: t.app.name, icon: t.app.icon, iconUrl: t.app.iconUrl, host };
}

export async function flowData(
	event: RequestEvent,
	cont: Continuation,
	step: Step,
	stage?: FlowData['stage']
): Promise<FlowData> {
	const { rt, session: s } = event.locals;
	const c = rt.config;
	const p = pending(rt, event.cookies);
	// Before any factor succeeded, nothing about the account shows (name, email, methods):
	// step 2 looks the same whether or not the username exists.
	const u = s?.user;
	const methods = {
		password: true,
		email: false,
		recovery: false,
		passkey: false,
		upstreams: [] as string[]
	};
	let emailMasked: string | null = null;
	let resendIn = 0;
	if (u) {
		const [keys, rec, links] = await Promise.all([
			rt.db.selectFrom('passkeys').select('id').where('user_id', '=', u.id).execute(),
			recoveryStatus(rt, u.id),
			rt.db.selectFrom('upstream_links').select('upstream').where('user_id', '=', u.id).execute()
		]);
		methods.password = !!u.password_hash && !c.auth.passkeysOnly;
		methods.email = !!(
			u.email &&
			u.email_verified &&
			c.smtp &&
			c.auth.emailOtp.login &&
			!c.auth.passkeysOnly
		);
		methods.recovery = rec.left > 0;
		methods.passkey = keys.length > 0;
		methods.upstreams = links.map((l) => l.upstream).filter((k) => c.upstreams.has(k));
		if (u.email) emailMasked = maskEmail(u.email);
		const last = await lastEmailCodeAt(rt, u.id, 'login');
		if (last) resendIn = Math.max(0, Math.ceil((last + 60e3 - Date.now()) / 1000));
	} else if (p) {
		// The same generic options for every typed username.
		methods.password = !c.auth.passkeysOnly;
		methods.email = emailLoginAllowed(rt);
		methods.passkey = true;
	}
	const login = p?.login ?? null;
	const limit = await check(
		rt,
		'password',
		u?.id ?? (await pendingUser(rt, p))?.id ?? login,
		event.locals.ip
	);
	const first = (u?.name ?? '').split(' ')[0] || u?.username || '';
	const enrolState = step.kind === 'enrol' ? step.state : null;
	let needsMfaFirst = false;
	if (step.kind === 'enrol' && s) {
		const { capability, levelOptions } = await import('../auth/levels.ts');
		const { enrolled } = await import('../auth/enrolment.ts');
		const cap = capability(await enrolled(rt, s.user.id), levelOptions(c));
		const { currentLevel } = await import('../auth/levels.ts');
		const cur = currentLevel(c, s.factors);
		// Adding a factor needs an mfa session, except a password-only user's first second factor.
		needsMfaFirst =
			cur !== 'mfa' &&
			cur !== 'strong' &&
			!(c.auth.inlineEnrolment && (cap === 'basic' || cap === null));
	}
	return {
		step: step.kind,
		stage:
			stage ??
			(step.kind === 'signin'
				? p
					? 'password'
					: 'start'
				: step.kind === 'stepup'
					? 'stepup'
					: step.kind === 'enrol'
						? 'enrol'
						: step.kind === 'noaccess'
							? 'noaccess'
							: step.kind === 'consent'
								? 'consent'
								: step.kind === 'resync'
									? 'resync'
									: 'start'),
		app: appView(rt, cont),
		verb: 'Signing in to',
		user: u ? { username: u.username, name: u.name, firstName: first } : null,
		login,
		methods,
		upstreams: [...c.upstreams.values()]
			.filter((x) => x.client_id)
			.map((x) => ({ key: x.key, name: x.displayName, type: x.type, icon: x.icon })),
		passkeysOnly: c.auth.passkeysOnly,
		emailMasked,
		resendIn,
		waitMs: limit.waitMs,
		stepup: step.kind === 'stepup' ? step.info : null,
		enrol: enrolState
			? {
					required: enrolState.required,
					because: enrolState.because?.name ?? null,
					daysLeft: enrolState.daysLeft,
					mandatory: enrolState.mandatory,
					forTarget: step.kind === 'enrol' && step.forTarget,
					inline: c.auth.inlineEnrolment,
					needsMfaFirst
				}
			: null,
		consent: step.kind === 'consent' ? step.info : null,
		resync:
			step.kind === 'resync'
				? {
						upstream: step.upstream,
						name: c.upstreams.get(step.upstream)?.displayName ?? step.upstream
					}
				: null,
		canCreateAccounts: [...c.upstreams.values()].some((x) => x.create_accounts),
		isAdmin: event.locals.perms.admin,
		abortable: cont.kind === 'interaction'
	};
}

/** Load for any flow page: finish straight away when nothing is needed. */
export async function flowLoad(event: RequestEvent, cont: Continuation): Promise<FlowData> {
	const { rt, session, groups } = event.locals;
	const step = await nextStep(rt, session, groups, cont);
	if (step.kind === 'done' && session)
		await finish(rt, session, cont, event.cookies, {
			ip: event.locals.ip,
			userAgent: event.locals.userAgent
		});
	if (step.kind === 'resync' && session)
		redirect(
			303,
			`/upstream/${step.upstream}/start?resync=1&return_to=${encodeURIComponent(event.url.pathname + event.url.search)}`
		);
	const want = event.url.searchParams.get('stage');
	const stage = want === 'email' || want === 'recovery' ? want : undefined;
	return flowData(
		event,
		cont,
		step,
		stage && (step.kind === 'signin' || step.kind === 'stepup') ? stage : undefined
	);
}

async function signedIn(
	event: RequestEvent,
	userId: string,
	factors: FactorUse[],
	opts: { remember?: boolean } = {}
) {
	const { rt } = event.locals;
	const existing = event.locals.session;
	if (existing && existing.user.id === userId) {
		await addFactors(rt, existing.session.id, factors);
	} else {
		if (existing) await revokeSession(rt, existing.session.id, 'switched account');
		const { token } = await createSession(rt, userId, factors, {
			ip: event.locals.ip,
			userAgent: event.locals.userAgent,
			remember: opts.remember ?? true
		});
		setSessionCookie(rt, event.cookies, token, opts.remember ?? true);
		event.locals.sessionToken = token;
	}
	setPending(rt, event.cookies, null);
	event.locals.session = await loadSession(
		rt,
		event.locals.sessionToken ?? event.cookies.get(sessionCookieName(rt))
	);
	event.locals.groups = await userGroups(rt, userId);
}

/** After a successful factor: go to the next step, or finish. */
async function proceed(
	event: RequestEvent,
	cont: Continuation,
	extra: { reauthDone?: boolean } = {}
): Promise<never> {
	const { rt } = event.locals;
	const s = event.locals.session!;
	const step = await nextStep(rt, s, event.locals.groups, cont, extra);
	// App and forward-auth sign-ins are logged by finish(); a portal sign-in is logged here, once its
	// last factor is done (finish() also runs for people who were already signed in).
	if (step.kind === 'done' && cont.kind === 'portal')
		await audit(rt, {
			action: 'signin.success',
			actor: {
				id: s.user.id,
				name: s.user.name,
				ip: event.locals.ip,
				userAgent: event.locals.userAgent,
				via: 'sign-in'
			},
			target: { type: 'user', id: s.user.id, name: s.user.name },
			details: { methods: s.factors.map((f) => f.m) }
		});
	if (step.kind === 'done')
		return finish(
			rt,
			s,
			cont,
			event.cookies,
			{ ip: event.locals.ip, userAgent: event.locals.userAgent },
			{ reauthDone: extra.reauthDone }
		);
	redirect(303, here(event));
}

function form(event: RequestEvent) {
	return event.request.formData();
}

export function flowActions(resolve: (event: RequestEvent) => Continuation) {
	return {
		continue: async (event: RequestEvent) => {
			const { rt } = event.locals;
			const login = String((await form(event)).get('login') ?? '').trim();
			if (!login) return fail(400, { error: 'Type your username or email' });
			setPending(rt, event.cookies, { login });
			redirect(303, here(event));
		},
		notyou: async (event: RequestEvent) => {
			setPending(event.locals.rt, event.cookies, null);
			redirect(303, here(event));
		},
		password: async (event: RequestEvent) => {
			const { rt } = event.locals;
			const cont = resolve(event);
			const fd = await form(event);
			const p = pending(rt, event.cookies);
			const s = event.locals.session;
			const userId = s?.user.id ?? (await pendingUser(rt, p))?.id ?? null;
			const account = userId ?? p?.login ?? null;
			// Reserve the attempt before the slow hash, so parallel guesses all count.
			const r = await reserve(rt, 'password', account, event.locals.ip);
			if (!r.ok) return fail(429, { error: 'wait', waitMs: r.limit.waitMs });
			const user = userId ? await getUser(rt, userId) : undefined;
			const ok = await verifyPassword(
				user?.password_hash ?? null,
				String(fd.get('password') ?? '')
			);
			if (!ok || !user || user.disabled_at || rt.config.auth.passkeysOnly) {
				const after = await failReserved(rt, 'password', account, event.locals.ip);
				signins.inc({ method: 'password', result: 'fail' });
				await audit(rt, {
					action: 'signin.failed',
					actor: {
						id: user?.id ?? null,
						name: user?.name ?? p?.login ?? null,
						ip: event.locals.ip,
						userAgent: event.locals.userAgent,
						via: 'sign-in'
					},
					details: { method: 'password' }
				});
				if (after.waitMs > 0) return fail(429, { error: 'wait', waitMs: after.waitMs });
				return fail(400, {
					error: `That password didn’t match. ${after.triesLeft} ${after.triesLeft === 1 ? 'try' : 'tries'} left before a short wait.`
				});
			}
			await succeed(rt, 'password', account, event.locals.ip);
			await signedIn(event, user.id, [{ m: 'password', at: Date.now() }], {
				remember: fd.get('remember') !== 'off'
			});
			return proceed(event, cont, { reauthDone: true });
		},
		emailSend: async (event: RequestEvent) => {
			const { rt } = event.locals;
			const p = pending(rt, event.cookies);
			if (!emailLoginAllowed(rt)) return fail(400, { error: 'Email codes aren’t turned on here.' });
			const u = event.locals.session?.user ?? (await pendingUser(rt, p));
			// Answer the same way whether or not the account exists.
			if (u?.email && u.email_verified) {
				const last = await lastEmailCodeAt(rt, u.id, 'login');
				if (!last || Date.now() - last > 60e3) {
					const code = await createEmailCode(rt, u.id, u.email, 'login');
					await sendMail(rt, u.email, 'login-code', { user: u.name.split(' ')[0], code }).catch(
						(e) => rt.log.error({ err: e }, 'sending login code failed')
					);
				}
			}
			redirect(303, `${here(event)}${here(event).includes('?') ? '&' : '?'}stage=email`);
		},
		emailVerify: async (event: RequestEvent) => {
			const { rt } = event.locals;
			const cont = resolve(event);
			const p = pending(rt, event.cookies);
			if (!emailLoginAllowed(rt))
				return fail(400, { error: 'Email codes aren’t turned on here.', stage: 'email' });
			const userId = event.locals.session?.user.id ?? (await pendingUser(rt, p))?.id;
			const account = userId ?? p?.login ?? null;
			const res = await reserve(rt, 'email', account, event.locals.ip);
			if (!res.ok) return fail(429, { error: 'wait', waitMs: res.limit.waitMs, stage: 'email' });
			const code = String((await form(event)).get('code') ?? '');
			const r = userId ? await verifyEmailCode(rt, userId, 'login', code) : { ok: false };
			if (!r.ok || !userId) {
				await failReserved(rt, 'email', account, event.locals.ip);
				return fail(400, { error: 'That code didn’t match, or it expired.', stage: 'email' });
			}
			await succeed(rt, 'email', userId, event.locals.ip);
			await signedIn(event, userId, [{ m: 'email', at: Date.now() }]);
			return proceed(event, cont, { reauthDone: true });
		},
		recovery: async (event: RequestEvent) => {
			const { rt } = event.locals;
			const cont = resolve(event);
			// A recovery code replaces a lost second factor: it never signs anyone in alone.
			const userId = event.locals.session?.user.id;
			if (!userId)
				return fail(400, {
					error: 'Sign in with your password or passkey first, then use a recovery code.',
					stage: 'recovery'
				});
			const res = await reserve(rt, 'recovery', userId, event.locals.ip);
			if (!res.ok) return fail(429, { error: 'wait', waitMs: res.limit.waitMs, stage: 'recovery' });
			const code = String((await form(event)).get('code') ?? '');
			const ok = await useRecoveryCode(rt, userId, code);
			if (!ok) {
				await failReserved(rt, 'recovery', userId, event.locals.ip);
				return fail(400, {
					error: 'That recovery code didn’t work. Each one works once.',
					stage: 'recovery'
				});
			}
			await succeed(rt, 'recovery', userId, event.locals.ip);
			await audit(rt, {
				action: 'factor.recovery_used',
				actor: { id: userId, name: null, ip: event.locals.ip, via: 'sign-in' },
				target: { type: 'user', id: userId }
			});
			await signedIn(event, userId, [{ m: 'recovery', at: Date.now() }]);
			return proceed(event, cont, { reauthDone: true });
		},
		totp: async (event: RequestEvent) => {
			const { rt, session } = event.locals;
			const cont = resolve(event);
			if (!session) redirect(303, here(event));
			const res = await reserve(rt, 'totp', session.user.id, event.locals.ip);
			if (!res.ok)
				return fail(429, {
					error: `Too many tries. Try again in ${formatWait(res.limit.waitMs)}.`
				});
			const code = String((await form(event)).get('code') ?? '');
			if (!(await verifyUserTotp(rt, session.user.id, code))) {
				const after = await failReserved(rt, 'totp', session.user.id, event.locals.ip);
				return fail(400, {
					error: `That code didn’t match. ${after.triesLeft > 0 ? 'Check the app and try the newest one.' : `Try again in ${formatWait(after.waitMs)}.`}`
				});
			}
			await succeed(rt, 'totp', session.user.id, event.locals.ip);
			await addFactors(rt, session.session.id, [{ m: 'totp', at: Date.now() }]);
			event.locals.session = await loadSession(rt, event.locals.sessionToken);
			return proceed(event, cont, { reauthDone: true });
		},
		skip: async (event: RequestEvent) => {
			const { rt, session } = event.locals;
			const cont = resolve(event);
			if (!session) redirect(303, here(event));
			await rt.db
				.updateTable('sessions')
				.set({ enrol_skipped_at: Date.now() })
				.where('id', '=', session.session.id)
				.execute();
			await audit(rt, {
				action: 'enrolment.skipped',
				actor: {
					id: session.user.id,
					name: session.user.name,
					ip: event.locals.ip,
					userAgent: event.locals.userAgent,
					via: 'sign-in'
				},
				target: { type: 'user', id: session.user.id, name: session.user.name }
			});
			event.locals.session = await loadSession(rt, event.locals.sessionToken);
			return proceed(event, cont);
		},
		help: async (event: RequestEvent) => {
			const { rt, session } = event.locals;
			if (!session) redirect(303, '/');
			const open = await rt.db
				.selectFrom('help_requests')
				.select('id')
				.where('user_id', '=', session.user.id)
				.where('resolved_at', 'is', null)
				.executeTakeFirst();
			if (!open) {
				await rt.db
					.insertInto('help_requests')
					.values({
						id: randomId(9),
						user_id: session.user.id,
						kind: 'enrolment',
						data: null,
						created_at: Date.now(),
						resolved_at: null,
						resolved_by: null
					})
					.execute();
				await audit(rt, {
					action: 'enrolment.help_requested',
					actor: { id: session.user.id, name: session.user.name, via: 'sign-in' },
					target: { type: 'user', id: session.user.id, name: session.user.name }
				});
				// The user's manager(s), or admins.
				const groups = await userGroups(rt, session.user.id);
				const managers = (await Promise.all(groups.map((g) => managersOf(rt, g))))
					.flat()
					.filter((m) => m.id !== session.user.id);
				const notify = managers.length ? managers : await adminUsers(rt);
				for (const m of notify)
					if (m.email)
						void sendMail(rt, m.email, 'help-request', {
							user: m.name.split(' ')[0],
							requester: session.user.name,
							link: `${rt.config.url}/admin/people/${session.user.id}`
						}).catch(() => {});
				rt.bus.publish({ type: 'activity', action: 'enrolment.help_requested' });
			}
			return { helpSent: true };
		},
		consent: async (event: RequestEvent) => {
			const { rt, session } = event.locals;
			const cont = resolve(event);
			if (!session || cont.kind !== 'interaction' || !cont.client)
				redirect(303, event.url.pathname);
			const fd = await form(event);
			// Only agree to what the flow is asking right now: someone not allowed in, below the
			// app's level or with enrolment due goes back to the flow instead.
			const step = await nextStep(rt, session, event.locals.groups, cont);
			if (step.kind !== 'consent' && step.kind !== 'done') redirect(303, here(event));
			const scopes = requestedScopes(cont.details.params);
			const info = step.kind === 'consent' ? step.info : null;
			if (info && fd.get('remember') !== 'off')
				await saveConsent(rt, session.user.id, cont.client.key, scopes, info.claims);
			if (info)
				await audit(rt, {
					action: 'consent.granted',
					actor: { id: session.user.id, name: session.user.name, via: 'sign-in' },
					client: cont.client.key,
					details: { claims: info.claims }
				});
			return finish(
				rt,
				session,
				cont,
				event.cookies,
				{ ip: event.locals.ip, userAgent: event.locals.userAgent },
				{ consented: !!info }
			);
		}
	};
}

export { FREE_TRIES };
