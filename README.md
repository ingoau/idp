# idp

> [!WARNING]
> **Very much a work in progress.** This is an early, pre-1.0 project: expect breaking changes, missing
> features and rough edges, and don't rely on it to guard anything important yet. **"idp" is a working
> name**, not the final one.

A self-hosted identity provider for homelabs and small communities. Everything is declared in YAML
except people, their group memberships and attribute values. Config lives in git next to your Compose
files; people and their access live in one SQLite file and are managed in a passkey-first web UI.

- **Config as code**: clients, groups, permissions, attributes, auth policy and branding in `config.d/*.yaml`,
  hot-reloaded, validated with file + line, with `idp plan` showing the diff before it applies.
- **Passkey first**: passkeys (incl. passkeys-only mode), password + TOTP, email codes, recovery codes,
  GitHub or any OIDC provider upstream, app passwords.
- **Security levels** `basic < mfa < strong`, enforced by idp before any login, with step-up, enrolment with a
  grace period, and a sudo window for sensitive admin actions.
- **One container, one SQLite file**: derived client secrets (nothing to store), live UI over SSE.
- **Apps without OIDC**: forward auth for Caddy/Traefik/nginx/NPM, and a read-only LLDAP-compatible LDAP server.

## Quick start

```sh
cd examples/compose          # idp + Caddy + a demo app behind forward auth
$EDITOR config/config.d/idp.yaml Caddyfile compose.yaml   # replace home.example
docker compose up -d
docker compose logs idp      # open the one-time setup link it prints
```

Point `id.home.example` and `whoami.home.example` at the host first, and open the setup link at that
address over HTTPS (not by IP: the first passkey belongs to the domain). The
[install guide](https://ingoau.github.io/idp/getting-started/install/) covers HTTPS on a LAN-only setup.

The first-run wizard writes `config.d/idp.yaml` if the folder is empty and writable, creates the first admin
with a passkey, checks your proxy, HTTPS, client IPs and hairpin DNS, and helps you add a first app.

**Back up `/data`.** It holds the database and `master.key`; losing the key changes every client secret.
Write a consistent snapshot of both to the host, outside the volume:

```sh
docker exec idp idp backup --out - > idp-backup.tar.gz
```

Without `--out`, `idp backup` writes to `/data/backups/`, which is inside the same volume (`master.key`
included), so copy those off the host. To keep the key out of `/data`, set `IDP_MASTER_KEY_FILE` (e.g. a
Docker secret). Restoring and a restore drill:
[Back up /data](https://ingoau.github.io/idp/getting-started/backups/).

## Configuration

Any number of YAML files under `config.d/`, any names; top-level maps are merged and a key defined twice is an
error naming both places. Every file starts with `version: 1` and a schema line for editor completion:

```yaml
# yaml-language-server: $schema=https://<your idp>/schema/v1.json
version: 1
clients:
  immich:
    url: https://photos.home.example
    redirect_uris: [https://photos.home.example/auth/login, app.immich:///oauth-callback]
    allowed_groups: [family] # required; ["*"] means anyone with an account
    level: basic # basic | mfa | strong
    attributes: [quota_gb]
groups:
  admins: { permissions: [admin], hidden: true }
  family:
    permissions: [{ manage_members: [family] }]
```

Every option is in the [configuration reference](https://ingoau.github.io/idp/reference/configuration/);
the JSON Schema (`/schema/v1.json`, served by your idp) documents them for editors.

## CLI

```
idp validate                      check config.d (file:line problems, exit 1 on errors)
idp plan                          what applying config.d would change
idp config migrate [--dry-run]    rewrite old config versions, keeping comments
idp client add-redirect <id> <uri>
idp secret show <id>              the derived client secret (audit-logged)
idp admin recover <username>      one-time setup link for a locked-out admin
idp import authelia <users.yml> | lldap --url … | authentik --url … --token …
idp users list [--json]           everyone, with status, sign-in methods and groups
idp backup [--out <file>|-]       consistent snapshot of the database + master.key (default /data/backups/)
idp restore <backup> [--force]    put a backup into the data dir (stop idp first)
idp keys rotate                   new OIDC signing key (old one stays published 2 days)
idp version
```

In the container: `docker exec idp idp <command>`, or `docker compose exec idp idp <command>` from the folder
with your `compose.yaml`. Details: [CLI reference](https://ingoau.github.io/idp/reference/cli/).

## Development

```sh
pnpm install
pnpm dev          # http://localhost:5173 with dev/config.d (sample apps) and dev/data
pnpm seed         # the people from the prototypes, password "correct horse battery"
pnpm test:unit -- --run
pnpm test:e2e     # Playwright, incl. Chrome's virtual WebAuthn authenticator
```

Stack: SvelteKit (Node adapter) + Svelte 5, Tailwind 4, bits-ui, roughjs; panva's `oidc-provider`
behind a thin raw layer (`/oidc`, `/.well-known`, `/verify`); SimpleWebAuthn, otplib, Kysely + better-sqlite3,
zod (schema → JSON Schema), `yaml` for comment-preserving edits. See `CLAUDE.md` for the code layout.

Documentation: **https://ingoau.github.io/idp/** (source in [`site/`](site), Astro + Starlight:
`pnpm --dir site install && pnpm --dir site dev`).

Guides: [forward auth and proxies](https://ingoau.github.io/idp/guides/forward-auth/),
[backups](https://ingoau.github.io/idp/getting-started/backups/),
[upgrading](https://ingoau.github.io/idp/getting-started/upgrading/). Threat model:
[Security & threat model](https://ingoau.github.io/idp/reference/security/). OpenID conformance results:
[docs/conformance.md](docs/conformance.md). Security policy: [SECURITY.md](SECURITY.md). Changes:
[CHANGELOG.md](CHANGELOG.md).

Licence: not decided yet.
