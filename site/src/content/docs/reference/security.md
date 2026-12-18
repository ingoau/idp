---
title: Security & threat model
description: What an attacker gets from each piece, how idp limits it, and how to report a vulnerability.
---

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/ingoau/idp/security/advisories/new) (also linked from
this website's [`security.txt`](https://ingoau.github.io/idp/.well-known/security.txt)). Include a
description, reproduction steps and the version (`idp version`). We aim to acknowledge within 3 days and
to ship a fix or mitigation within 30 days, and will credit you unless you prefer otherwise.

## Threat model

| Compromised | What an attacker gets | Mitigations |
| --- | --- | --- |
| Database (`/data/idp.db`) alone | People, memberships, password hashes (argon2id), passkey public keys, encrypted TOTP seeds, hashed recovery codes and app passwords, audit log | Client secrets can't be derived and TOTP seeds can't be decrypted without the master key. Keep `IDP_MASTER_KEY_FILE` outside `/data` so a leaked data backup can't decrypt anything |
| Master key alone | Every client secret, webhook and LDAP service secret (all derived); TOTP seeds if the database leaks too | Rotate: replace the key, re-paste client secrets. Store it as a Docker secret |
| Config repo (write access) | Can add clients, grant groups permissions, release attributes, add redirect URIs | Treat config like code and review changes. `idp plan` and the admin Config page show diffs; newly released attributes are flagged and trigger re-consent. Configs with no admin group are refused |
| A person's password | Apps at `basic` only | `mfa` and `strong` apps need passkeys or a second factor; rate limiting with slow-down (no lockout); optional breached-password check |
| A device on the LAN | Nothing by default (no proxy is trusted). With `trusted_proxies: [private]`, it can spoof `X-Forwarded-For`, so its requests are rate-limited and audited under an IP it chooses | idp trusts no proxy by default, and the public origin always comes from config, so a spoofed `X-Forwarded-Host` can't change it. Forward auth (`/verify`) answers only trusted proxies. On shared networks list only the proxy's address instead of `private`. Rate limits are also per account |
| A backup archive | Everything in `/data`, including `master.key` when it lives there | Store backups like a password database (encrypted, off the host), or keep the key outside `/data` with `IDP_MASTER_KEY_FILE` so archives don't include it |
| An admin's session | Routine admin actions | Sensitive actions need a fresh passkey within the sudo window (15 minutes). No impersonation |

**Out of scope for v1:** multi-instance high availability, SAML, protection against a malicious host OS.

## Protocol and web hygiene

- Exact redirect URI matching; `javascript:` and `data:` URIs rejected.
- PKCE with S256 only; RS256 signing with JWKS rotation and overlap (`idp keys rotate`).
- Strict Content Security Policy; no external resources, including from custom CSS.
- `__Host-` session cookie (`Secure`, `HttpOnly`, `SameSite=Lax`); CSRF checks on every form.
- Every `return_to`, `rd` and "Back to…" target is checked against the portal and configured hosts.
- No proxy is trusted by default; `X-Forwarded-*` is read only from `server.trusted_proxies`, and the
  public origin always comes from config, never from request headers.
- Back-channel logout when sessions end, people are disabled or lose access.
- Rate limits per IP and per account on passwords, email codes, TOTP, recovery codes and LDAP binds, with
  exponential slow-down instead of lockout.
- Errors shown to people who aren't admins carry only a reference code; admins look it up in Activity.

## No surprise traffic

idp makes no telemetry calls. Outbound traffic is limited to:

- an update check against GitHub releases (nothing identifying; `ops.update_check: false` turns it off),
- app icon fetches from selfh.st's CDN, cached in `/data` (`ops.icon_fetch: false`),
- what you configure: SMTP, webhooks, upstream providers, back-channel logout calls,
- the optional breached-password check (a 5-character hash prefix).

Fonts are bundled. Browsers only ever talk to idp.
