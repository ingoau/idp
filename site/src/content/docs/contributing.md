---
title: Contributing
description: Run idp locally, run the tests, and find your way around the code.
---

idp is pre-1.0 and its licence isn't decided yet, so outside pull requests are on hold until it is.
Bug reports, reproduction steps and documentation fixes in issues are very welcome. For security issues,
see [Security](/reference/security/#reporting-a-vulnerability).

## Running it

```sh
pnpm install
pnpm dev          # http://localhost:5173 with dev/config.d (sample apps) and dev/data
pnpm seed         # the people from the prototypes, password "correct horse battery"
```

## Tests and checks

```sh
pnpm test:unit -- --run       # Vitest
pnpm test:e2e                 # Playwright, incl. Chrome's virtual WebAuthn authenticator
npx tsc --noEmit -p .         # types
npx svelte-check
```

Passkey flows are tested end to end with Playwright's virtual authenticator; OIDC sign-in and forward auth
have their own end-to-end suites.

## Stack

SvelteKit (Node adapter) with Svelte 5, Tailwind 4, bits-ui and rough-notation for the UI; panva's
`oidc-provider` behind a thin raw HTTP layer (`/oidc`, `/.well-known`, `/verify`); SimpleWebAuthn,
otplib, Kysely with better-sqlite3, zod (which also generates the JSON Schema) and `yaml` for
comment-preserving edits.

## Layout

| Path                                                                             |                                                                                                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/server/`                                                                | All server code. Relative imports with `.ts` extensions, so it also runs under `tsx` for the CLI                                      |
| `src/lib/server/config/`                                                         | Schema (zod) → load (file + line problems) → resolve (defaults, cross-checks) → manager (watch, last-good, reconcile) → plan → writer |
| `src/lib/server/auth/`                                                           | Levels, sessions with the factor log, passkeys, factors, enrolment, rate limits                                                       |
| `src/lib/server/oidc/`                                                           | `oidc-provider` setup; every authorization goes through `/interaction/[uid]`                                                          |
| `src/lib/server/forwardauth/`, `ldap/`, `upstreams/`, `importers/`, `migration/` | One folder per feature                                                                                                                |
| `src/lib/server/services/`                                                       | People, groups, invites, join requests, audit, webhooks, email                                                                        |
| `src/lib/components/`                                                            | Shared UI: `Mark`, `Button`, `AuthShell`, `PortalShell`, `Doodle`, …                                                                  |
| `src/routes/`                                                                    | Portal, `admin/`, `interaction/[uid]`, `signin`, `setup`, `api/*`                                                                     |
| `src/cli/`                                                                       | The `idp` command                                                                                                                     |
| `site/`                                                                          | This website (Astro + Starlight)                                                                                                      |

## UI conventions

Hand-drawn marks mean the same thing everywhere: **highlight** = you are here, **amber underline** =
needs doing, **box** = copy this (shown once), **circle** = new, **strike** = gone, **bracket** = these
belong together. Copy is friendly, plain and short, and never names internals to people who aren't admins.
Every state-changing action writes to the audit log and publishes an event so open pages refresh.

## This site

```sh
pnpm --dir site install
pnpm --dir site dev           # the configuration reference is generated from static/schema/v1.json
pnpm --dir site build
```

Pages are Markdown under `site/src/content/docs/`. Option descriptions for the configuration reference
live in `site/scripts/config-docs.mjs`; `node site/scripts/gen-config-reference.mjs --strict` fails when a
schema option has no description.
