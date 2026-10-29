# Threat model (summary)

| Asset compromised | What an attacker gets | Mitigations |
| --- | --- | --- |
| Database (`/data/idp.db`) alone | Users, memberships, hashed passwords (argon2id), passkey public keys, encrypted TOTP seeds, hashed recovery codes/app passwords, audit log | Cannot derive client secrets or decrypt TOTP seeds without the master key. Keep `IDP_MASTER_KEY_FILE` outside `/data` so a leaked data backup can't decrypt anything. |
| Master key alone | Every client secret, webhook and LDAP service secret (derived), TOTP seeds if the DB also leaks | Rotate: replace the key, re-paste client secrets. Store as a Docker secret. |
| Config repo (write access) | Can add clients, grant groups permissions, release attributes, add redirect URIs | Treat config like code: review changes. `idp plan` and the admin Config page show diffs; new attribute releases are flagged and trigger re-consent. Guards refuse configs with no admin group. |
| A user's password | `basic` apps only | Security levels: `mfa`/`strong` apps need passkeys/TOTP; slow-down rate limiting (no lockout); optional HIBP check. |
| An admin's session | Routine admin actions | Sensitive actions need a fresh passkey within the sudo window (15 min). No impersonation. |

Out of scope for v1: multi-instance HA, SAML, protecting against a malicious host OS.
Protocol hygiene: exact redirect URI matching, S256-only PKCE, RS256 with JWKS rotation and overlap,
strict CSP, `__Host-` session cookie, CSRF checks on every form, back-channel logout.
