# idp — notes for contributors (human or agent)

Self-hosted identity provider: config-as-code (YAML in `config.d`) + people/memberships in SQLite,
passkey-first UI. The full design plan is the source of truth for behaviour; UI follows the
prototype PDF (hand-drawn marks, Lexend + Caveat, off-white page, white bordered cards).

## Layout

- `src/lib/server/` — all server code. **Relative imports with `.ts` extensions only, no `$app`/`$env`/`#lib`**,
  so it also runs under `tsx` (CLI, scripts). Exception: `src/lib/server/web/*` (SvelteKit helpers) may import `@sveltejs/kit`.
  - `runtime.ts` the singleton (`rt`): `rt.config` (resolved config), `rt.db` (Kysely), `rt.keys`, `rt.bus` (events), `rt.log`, `rt.feature(key, init)` for per-feature state.
  - `config/` schema (zod) → load (file+line problems) → resolve (defaults, cross-checks) → manager (watch, last-good, reconcile) → plan → writer (comment-preserving edits).
  - `db/` schema types + SQL migrations (append new migrations, never edit shipped ones once released).
  - `auth/` levels (basic<mfa<strong), sessions (factor log), passkeys, factors (password/TOTP/recovery/app passwords/email codes), enrolment, ratelimit.
  - `oidc/` oidc-provider setup; every authorization goes through `/interaction/[uid]`.
  - `forwardauth/verify.ts` `/verify` handler. `http.ts` raw layer in front of SvelteKit (dev: vite plugin; prod: `server/index.js`).
  - `services/` directory (users, groups, access, attributes), accounts (invites, setup links, admin actions), requests (join requests), audit, webhooks, email.
  - `web/` SvelteKit-side helpers: `flow.ts` (what a sign-in needs next), `signin.ts` (shared load/actions), `finish.ts`, `guard.ts` (requireUser/requireAdmin/sudo), `setup.ts`, `portal.ts`.
- `src/lib/components/` shared UI: `Mark` (roughjs, drawn server-side from a fixed seed: `src/lib/marks.ts`, shared with the docs site), `Button`, `AuthShell` (centred auth pages), `PortalShell`, `AppIcon`, `AppTile`, `Avatar`, `LevelBadge`, `Pill`, `CodeInput`, `CopyField`, `Doodle`, `Divider`, `SignedInAs`.
- `src/routes/` — `(portal)/` user pages, `admin/`, `interaction/[uid]`, `signin`, `fa/start`, `api/*`.

## Conventions

- Marks mean the same thing everywhere: highlight = you are here; amber underline = needs doing; box = copy this (shown once);
  circle = new; strike = gone; bracket = these belong together. Use `<Mark type=…>`.
- Colours via Tailwind tokens from `layout.css`: `bg-page bg-card border-line text-ink text-ink-2 text-muted text-faint bg-field bg-highlight text-accent bg-todo`.
  Cards: `idp-card` (+ `idp-list` for divided rows). Inputs: `idp-input`, labels `idp-label`, hints `idp-hint`. Headline greetings/titles: `idp-script` (Caveat).
- Copy: friendly, plain, short; never name internals to non-admins. Errors to non-admins show a reference code.
- Every state-changing action writes `audit()`; publish bus events so SSE clients refresh (`depends('live:<event>')` in loads).
- Sensitive admin actions: check `needsSudo(event)`; return `fail(403, { sudo: true })` so the UI shows the passkey "Quick check" modal.
- Lucide has no brand icons; use `GithubIcon.svelte`.

## Running

- `pnpm dev` (port 5173, config `dev/config.d`, data `dev/data`), `pnpm seed` (prototype people; password `correct horse battery`).
- Screenshots: `node scripts/shot.mjs <url> <out.png> [w] [h] [light|dark] [user:password]`.
- Type check: `npx tsc --noEmit -p .`; svelte: `npx svelte-check`. Unit tests: `pnpm test:unit -- --run`.
