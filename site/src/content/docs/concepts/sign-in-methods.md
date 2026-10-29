---
title: Sign-in methods
description: Passkeys, passwords, TOTP, email codes, recovery codes, upstream providers and app passwords, and what each counts as.
---

Passkeys are the primary method. Everything else is there for people and devices that need it.

| Method                              | Used for                           | Counts as                     | Alone reaches | `amr`                |
| ----------------------------------- | ---------------------------------- | ----------------------------- | ------------- | -------------------- |
| Passkey (with user verification)    | Sign-in, sign-up, step-up          | 2 factors, phishing-resistant | `strong`      | `hwk`/`swk` + `user` |
| Security key (no user verification) | Second factor                      | 1, phishing-resistant         | `basic`       | `hwk`/`swk`          |
| Password                            | Sign-in                            | 1                             | `basic`       | `pwd`                |
| Authenticator app (TOTP)            | Second factor                      | 1                             | —             | `otp`                |
| Email code                          | Passwordless sign-in               | 1                             | `basic`       | `otp` + `email`      |
| Upstream (GitHub, any OIDC)         | Sign-in                            | 1 (or `trust_level`)          | `basic`       | `fed`                |
| Recovery code                       | Replaces a lost factor             | 1, single use                 | —             | `otp`                |
| App password                        | LDAP bind, forward-auth basic auth | 1, one app only               | `basic`       | —                    |

Synced passkeys (iCloud Keychain, Google Password Manager, 1Password, Bitwarden) count like any other.
Invite links, setup links and password-reset emails bootstrap trust but are not factors; a reset email
never removes a second factor.

## The sign-in screen

1. **First screen:** "Sign in with a passkey" (and passkey autofill on the username field), buttons for
   upstream providers, and a username-or-email field.
2. **Second screen:** only the methods that account has: password, "email me a code", recovery code.
   Unknown usernames get the normal password screen, so the form doesn't reveal who has an account.
3. **Passkeys-only mode** (`auth.passkeys_only: true`): the first screen is the passkey button plus
   providers; the second never appears.
4. Signing up from an invite registers a passkey first.

## Passwords

Optional; people can delete theirs once they have a passkey. Length limits are configurable
(`auth.password.min_length`, default 12), and `check_breached: true` rejects passwords known from
breaches using Have I Been Pwned's k-anonymity API. Hashes are argon2id.

Failed attempts are rate limited per account and per IP with an exponential slow-down, not a lockout, so
nobody can lock someone else out by guessing.

## Email codes

Six digits, valid for 10 minutes, single use, five attempts, rate limited. Needs [SMTP](/guides/email/)
and a verified address. Turn sign-in by code off with `auth.email_otp.login: false`.

## Recovery codes

Ten by default (`auth.recovery_codes`), shown once, each usable once. They count towards `mfa`, never
`strong`.

## App passwords

For things that can't do a browser sign-in: LDAP binds and WebDAV-style clients behind forward auth.
People create them in **Security**, each scoped to one app, shown once, revocable, with "last used".
They count as `basic`; apps that need more reject them unless the client sets
`allow_app_passwords_above_basic`.
