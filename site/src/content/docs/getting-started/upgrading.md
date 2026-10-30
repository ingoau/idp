---
title: Upgrading
description: Back up, pull the new image, let migrations run. What changed between versions and what to do about it.
---

## How to upgrade

1. **Read the [changelog](https://github.com/idp-dev/idp/blob/main/CHANGELOG.md)** for every version
   between yours (`docker exec idp idp version`) and the new one. Breaking changes are listed first.
2. **Back up**, to the host:

   ```sh
   docker exec idp idp backup --out - > idp-before-upgrade.tar.gz
   ```

3. **Pull and restart:**

   ```sh
   docker compose pull idp
   docker compose up -d idp
   docker compose logs idp
   ```

   Database migrations run on start, before idp serves anything. The log's first line and `/health`
   show the new version.

Pin a version in `compose.yaml` (`ghcr.io/idp-dev/idp:0.1` follows patch releases of 0.1,
`ghcr.io/idp-dev/idp:0.1.0` stays put) rather than `latest`, so upgrades happen when you choose. You can
[verify the image](/getting-started/install/#verify-the-image) before you start it.

## No downgrades

Migrations only go forward. Don't start an older idp on a database a newer one has migrated: it doesn't
know the newer schema. (`idp restore` refuses a backup from a newer version for the same reason.) To go back, stop idp, put the old image tag back, and
[restore](/getting-started/backups/#restoring) the backup you took before upgrading. Anything that
happened since (new people, new passkeys, sign-ins) is lost, so decide quickly.

## Config

Your `config.d` files carry `version: 1`. When a release introduces a new config version, the changelog
says so; `idp config migrate --dry-run` shows the rewrite of your files, and `idp config migrate` applies
it, keeping your comments. Run `idp validate` (and `idp plan`) before restarting.

## Changes that need you

### 0.1.0 (from pre-release builds)

- **Trusted proxies.** idp trusts no proxy by default. Older builds trusted loopback and private
  addresses; without that, every request shows the proxy's IP and forward auth answers `400`. Add your
  proxy:

  ```yaml
  server:
    trusted_proxies: [private] # or exactly your proxy's address
  ```

  The admin overview names the proxy it sees and the line to paste. Behind Cloudflare Tunnel, list
  `cloudflared`'s address too: `client_ip_header` is only read from a trusted proxy.
- **Forward auth fails closed.** `/verify` answers `400` to anyone but a trusted proxy. nginx and Nginx
  Proxy Manager: update the `location = /idp-verify` block from the
  [forward auth guide](/guides/forward-auth/#proxy-snippets) (it now blanks `X-Forwarded-Host` and
  `X-Forwarded-Uri` and sends `X-Forwarded-Method`). Traefik: remove `trustForwardHeader: true`.
- **Public address from config only.** idp no longer derives its address from request headers. If links
  in emails or redirects pointed somewhere odd before, check `server.url`.
- **Email queue.** Mail is queued in the database and sent by the server in the background, with retries.
  The CLI only queues; a running server sends. See [Email](/guides/email/#delivery-and-retries).
- **Backups.** `idp backup` without `--out` now writes to `/data/backups/` (inside the data volume). Copy
  those off the host, or use `--out -` as above.
- **File permissions.** On start idp tightens the data dir to `0700` and the database and `master.key`
  to `0600`. If something else on the host read those files (a backup agent running as another user),
  back up with `idp backup` instead.
- **Sessions and factors.** Changing sign-in methods now asks for a fresh sign-in (within
  `admin.sudo_window`), and signing out everywhere or resetting someone's MFA or password revokes apps'
  refresh tokens: apps may ask people to sign in again afterwards. Setup links go only to verified
  email addresses.
- **security.txt.** Instances no longer serve `/.well-known/security.txt`. Publish your own from the
  proxy if you want one.
