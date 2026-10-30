---
title: Troubleshooting
description: The problems people actually hit, and how to fix them.
---

Errors shown to people carry a **reference code** like `7F3A-91C2`. Admins can search for it in
**Admin → Activity** to see the full detail.

## Apps can't reach idp (hairpin DNS)

**Symptoms:** an app on the same server times out fetching
`https://id.home.example/.well-known/openid-configuration`, or the token exchange fails after a
successful sign-in. The browser can reach idp; the app's container can't.

Apps must reach idp's *public* address, because the issuer in tokens has to match. If your router doesn't
loop traffic back to your own public IP, either:

- add a local DNS record (Pi-hole, AdGuard, router) pointing `id.home.example` at the proxy's LAN address, or
- for apps in the **same Compose project** as the proxy, give the proxy a network alias with idp's public
  name (the [example compose file](/getting-started/install/#the-compose-file) does this), so the app's
  lookups land on the proxy directly:

  ```yaml
  caddy:
    networks:
      default:
        aliases: [id.home.example]
  ```

- for apps in **another Compose project** on the same host, send idp's name to the host, where the proxy
  publishes port 443:

  ```yaml
  extra_hosts: ['id.home.example:host-gateway']
  ```

  Put this on the *app's* service, not on idp. (Or attach the app to the proxy's network as an external
  network and rely on the alias.)

The first-run wizard tests this.

## Client IPs all show the proxy's address, or forward auth returns 400

idp trusts no proxy by default, so it ignores `X-Forwarded-*` from yours: every request shows the proxy's
IP (in rate limits and the audit log), and `/verify` can't tell which app is being asked about. Sign-in
itself still works.

The admin overview shows a banner naming the proxy's address, with the exact lines to paste, for
example:

```yaml
server:
  trusted_proxies: [172.18.0.5]
```

It also suggests a wider range in case the proxy's address changes (the Docker network's `/16`, or
`private` for any private address). The setup wizard's "Your real IP comes through" check shows the
same. Use `loopback` for a proxy on the same host. idp also logs one warning per untrusted proxy.

Upgrading from an older version? It trusted loopback and private ranges by default; add
`trusted_proxies: [private]` to keep that behaviour.

Behind Cloudflare Tunnel use `client_ip_header: CF-Connecting-IP`, and list `cloudflared`'s address in
`trusted_proxies`: the header is only honoured from a trusted proxy. If requests reach idp directly (not
through the proxy), the admin overview warns; don't publish port 8080.

Forward auth answers `400` to anyone not in `trusted_proxies`, and when the proxy doesn't say which URL
it's asking about (see below).

## "Redirect URI mismatch"

The app sent a redirect URI that isn't in the client's `redirect_uris`; matching is exact (scheme, host,
port, path, trailing slash). As an admin, open the failing sign-in: you'll see the URI the app sent, the
allowed ones and the file and line defining the client, with a snippet to add to that file. With
[writable mode](/concepts/config-as-code/#writable-mode) (`config.writable: true` and `/config` mounted
read-write) you can run `idp client add-redirect <id> <uri>` instead, and if only the path differs from the
client's `url`, **Allow this address** fixes it in one click. With the default read-only mount, edit the
YAML. Blocked redirects also show up on the overview under *Needs you*.

Common causes: the app's public URL setting is wrong (`http://` vs `https://`, missing port), or a
mobile app uses a custom scheme you haven't listed.

## Invalid token, "iat in the future", codes rejected (clock skew)

Tokens, TOTP codes and handoff codes depend on time. Make sure the host runs NTP
(`timedatectl status` should say "System clock synchronized: yes"); containers use the host's clock. The
wizard's checks compare idp's clock with your browser's.

## Passkeys stopped working after a domain change

Passkeys belong to a WebAuthn relying-party ID (`auth.rp_id`, default: the host of `server.url`). Changing
the address or `rp_id` makes existing passkeys unusable on the new one. Put the old address back, then
follow [Moving to a new domain](/guides/domain-migration/), which lets people add a passkey for the new
address while the old one still works. Anyone already locked out gets a setup link from an admin (or
`idp admin recover <username>` for admins).

## Locked out of the admin

Run `docker exec idp idp admin recover <username>` and open the printed link to add a new passkey.

## Config changes don't apply

A broken config is held back while the last good one keeps running. Check `docker exec idp idp validate`
or the admin Config page for the file and line. `/health` reports `"config":"last-good"` meanwhile. If
nothing is reported, make sure the file ends in `.yaml` and sits under `IDP_CONFIG_DIR`.

## Forward auth loops back to sign-in

- The protected host must be under a `forward_auth.domains` entry (default: the parent domain of
  `server.url`), otherwise it never receives the cookie.
- The proxy must pass the original host and path (`X-Forwarded-Host`/`X-Forwarded-Uri` for Caddy and
  Traefik, `X-Original-URL` for nginx), or idp answers `400`. Use the snippets in
  [Forward auth](/guides/forward-auth/#proxy-snippets).
- The host needs a `forward_auth` rule; without one, idp answers `403`.
- The proxy must be in `server.trusted_proxies`, or its forwarded headers are ignored
  ([see above](#client-ips-all-show-the-proxys-address-or-forward-auth-returns-400)).

## Live updates don't arrive

The portal and admin use Server-Sent Events on `/api/events`. Proxies that buffer responses delay them;
idp sends `X-Accel-Buffering: no` for nginx. Other proxies may need buffering turned off for that path.
