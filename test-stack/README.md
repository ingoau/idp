# Test stack

The production idp image behind a real reverse proxy, logging into real apps, driven by Playwright.
CI runs it on every push and PR (`.github/workflows/stack.yml`).

```sh
test-stack/up.sh         # build idp, start everything, seed people, wire client secrets (~2 min first time)
test-stack/run-tests.sh  # Playwright; extra args pass through (e.g. `grafana`, `--headed`)
test-stack/down.sh       # remove containers, volumes, network and .state/ (--images: also the built images)
```

Needs Docker with Compose, Node + `pnpm install` at the repo root, and Chromium for Playwright
(`npx playwright install chromium`). Port `127.0.0.1:18443` must be free.

## What's in it

| Service   | URL (from the browser _and_ from containers) | What it checks                                                                   |
| --------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| `caddy`   | `:18443`, `tls internal`                     | the proxy; forward auth with `copy_headers`                                      |
| `idp`     | https://id.idp.localhost:18443               | built from the repo `Dockerfile`; config `config/config.d` mounted read-only     |
| `grafana` | https://grafana.idp.localhost:18443          | `generic_oauth`, role from the `groups` claim (`grafana-admins` → Admin)         |
| `forgejo` | https://git.idp.localhost:18443              | OIDC login source (added with `forgejo admin auth add-oauth`), auto-registration |
| `whoami`  | https://whoami.idp.localhost:18443           | behind Caddy `forward_auth` → idp `/verify`; echoes the `Remote-*` headers       |
| `mailpit` | https://mail.idp.localhost:18443             | idp's SMTP; tests read codes and links from its API                              |
| `bcl`     | https://bcl.idp.localhost:18443              | `bcl/server.mjs`: a dependency-free RP that records back-channel logout tokens   |
| `ldap`    | (tool, `docker compose run --rm ldap …`)     | `ldapsearch`/`ldapwhoami` against idp's LDAP on `idp:3890`                       |

**One issuer URL for everyone.** Chrome resolves `*.localhost` to loopback, where Caddy's port is published.
Inside the Compose network Caddy carries network aliases for every `*.idp.localhost` name and listens on
the same port 18443, so apps reach idp server-to-server at exactly the issuer the browser sees (hairpin).
Containers trust Caddy's internal root CA, which `up.sh` copies to `.state/ca.crt`
(`NODE_EXTRA_CA_CERTS` for Node, `SSL_CERT_FILE` for Forgejo, `tls_client_ca` for Grafana).

**Seeding.** `seed/seed.mts` runs inside the idp container against the same database as the server and
creates `ada` (admin), `bob`, `carol`, `dana`, `pat`, `lee` (family) and `eve` (no groups), all with the
password `correct horse battery`. Admins get a passkey in the tests through `idp admin recover` and Chrome's
virtual authenticator. Client secrets come from `idp secret show <client>` (derived, nothing stored) and are
written to `.state/secrets.env` for the apps; the LDAP service account's bind DN and password come from the
same command.

## Tests (`tests/*.spec.ts`)

- **grafana**: sign in via idp with consent; the Grafana API shows the user with name, email and the mapped role.
- **forgejo**: sign in via idp; the account is created from `preferred_username`, `name` and `email`.
- **forwardauth**: signed out → 302 to `/fa/start` (401 for API clients); signed in → identity headers reach
  whoami and spoofed `Remote-User` doesn't; someone outside the group gets "Not this one".
- **email**: sign-in code, password reset link, and an admin invite, all read from Mailpit.
- **passkey**: setup link → passkey → sign out → passkey sign-in (CDP virtual authenticator).
- **backchannel**: signing out of idp delivers a valid, signed `logout+jwt` to the RP with the right `sid`.
- **ldap**: service account search scoped to its groups; a person binds with an app password, never the account password.
- **admin**: no "untrusted forwarder" banner, Activity shows the browser's address (the Docker gateway), not
  Caddy's; the setup wizard's checks (reach, HTTPS, hairpin DNS, forward-auth cookie, SMTP) pass.

Everything is labelled `owner=idp-test-stack` and lives in the Compose project `idp-test-stack`.
