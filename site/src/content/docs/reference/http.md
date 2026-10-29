---
title: HTTP endpoints
description: The protocol, forward-auth, health, metrics and event endpoints idp serves.
---

idp listens on plain HTTP (`HOST`:`PORT`, default `0.0.0.0:8080`) behind your HTTPS proxy. All URLs
below are relative to `server.url`.

## OpenID Connect

The issuer is `server.url` itself.

| Path                                      |                                                                 |
| ----------------------------------------- | --------------------------------------------------------------- |
| `/.well-known/openid-configuration`       | Discovery document                                              |
| `/.well-known/oauth-authorization-server` | OAuth 2.0 metadata (same content)                               |
| `/oidc/auth`                              | Authorization endpoint                                          |
| `/oidc/token`                             | Token endpoint                                                  |
| `/oidc/me`                                | Userinfo                                                        |
| `/oidc/jwks`                              | Signing keys (RS256)                                            |
| `/oidc/logout`                            | End session (RP-initiated logout)                               |
| `/oidc/token/revoke`                      | Token revocation                                                |
| `/oidc/token/introspect`                  | Token introspection                                             |
| `/interaction/<uid>`                      | Sign-in, step-up and consent pages for an authorization request |

Supported: authorization code flow with PKCE (S256 only; required for public clients), refresh tokens,
`acr_values` (`basic`, `mfa`, `strong`), the `claims` parameter, back-channel logout, RP-initiated logout.
Scopes: `openid`, `profile`, `email`, `groups`, `offline_access`.

## Forward auth

| Path                 |                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `/verify`            | For Caddy and Traefik: `200` with identity headers, `302` to sign in, `403`                             |
| `/verify/nginx`      | For nginx `auth_request`: `401` instead of `302` (also when `X-Original-URL` is sent, or `?mode=nginx`) |
| `/fa/start?rd=<url>` | Where unauthenticated requests are sent; returns to `rd` after sign-in                                  |

See [Forward auth](/guides/forward-auth/).

## Operations

| Path                        |                                                                                                                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health`                   | `{"status":"ok","config":"ok" \| "last-good","version":"…"}`; used by the container health check                                                                                       |
| `/metrics`                  | Prometheus metrics (when `ops.metrics` is on): `idp_http_request_duration_seconds`, `idp_signins_total`, `idp_forward_auth_total`, `idp_active_sessions`, `idp_users`, `idp_config_ok` |
| `/schema/v1.json`           | The config JSON Schema, for editor completion                                                                                                                                          |
| `/.well-known/security.txt` | Security contact                                                                                                                                                                       |
| `/.well-known/webauthn`     | WebAuthn related origins (current, next and previous addresses) during a domain move                                                                                                   |

`/metrics` has no authentication; don't route it through your public proxy, or block it there.

## UI and API

| Path                       |                                                                               |
| -------------------------- | ----------------------------------------------------------------------------- |
| `/`                        | The portal (apps launcher)                                                    |
| `/signin`, `/signed-out`   | Sign-in and signed-out pages                                                  |
| `/admin`                   | The admin UI                                                                  |
| `/setup`                   | First-run wizard and setup links                                              |
| `/api/events`              | Server-Sent Events stream for live updates (per person, cookie-authenticated) |
| `/upstream/<key>/callback` | Callback URL to register at an [upstream provider](/guides/upstreams/)        |
