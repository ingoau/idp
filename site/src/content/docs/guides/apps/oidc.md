---
title: Any OIDC app
description: Everything an OpenID Connect app needs to sign in with idp, the claims it receives, and the options that matter.
---

idp is a standard OpenID Connect provider built on panva's `oidc-provider` (an OpenID Certified
implementation). If an app has a "Sign in with OpenID Connect", "Generic OAuth" or "SSO" setting, it can
use idp. Per-app pages in this section are worked examples of the same steps.

## 1. Declare the client

```yaml title="config.d/apps.yaml"
version: 1
clients:
  myapp: # the client ID
    url: https://myapp.home.example
    redirect_uris: [https://myapp.home.example/oauth/callback]
    allowed_groups: [family] # required; ["*"] = anyone with an account
    level: basic # basic | mfa | strong
```

The app's documentation tells you its redirect URI (sometimes called callback URL). It must match
exactly; if it doesn't, admins get a [screen with the fix](/getting-started/first-app/#when-the-redirect-doesnt-match).

## 2. Values for the app

| App asks for                      | Value                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| Issuer / authority / provider URL | `https://id.home.example`                                                                     |
| Discovery URL                     | `https://id.home.example/.well-known/openid-configuration`                                    |
| Client ID                         | the key, e.g. `myapp`                                                                         |
| Client secret                     | **Admin → Apps → _app_**, or `docker exec idp idp secret show myapp`                          |
| Scopes                            | `openid profile email groups` (add `offline_access` for refresh tokens)                       |
| Authorization endpoint            | `https://id.home.example/oidc/auth`                                                           |
| Token endpoint                    | `https://id.home.example/oidc/token`                                                          |
| Userinfo endpoint                 | `https://id.home.example/oidc/me`                                                             |
| JWKS                              | `https://id.home.example/oidc/jwks`                                                           |
| End session (logout)              | `https://id.home.example/oidc/logout`                                                         |
| Token auth method                 | `client_secret_basic` (set `token_auth_method: client_secret_post` if the app only does that) |
| Signing algorithm                 | RS256                                                                                         |
| Username claim                    | `preferred_username`                                                                          |

Apps that run on the same server as idp must be able to reach `https://id.home.example` from inside
their container. If discovery times out, see [hairpin DNS](/reference/troubleshooting/#apps-cant-reach-idp-hairpin-dns).

## Claims

| Scope     | Claims                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openid`  | `sub` (a stable UUID, never the username), `acr`, `amr`, `auth_time`, `sid`, plus released [attributes](/concepts/people-and-groups/#attributes) |
| `profile` | `name`, `preferred_username`, `nickname`, `picture`, `updated_at`                                                                                |
| `email`   | `email`, `email_verified`                                                                                                                        |
| `groups`  | `groups`: by default only the groups listed in the client's `allowed_groups` (`groups_claim: all` sends every group)                             |

`acr` is the highest [security level](/concepts/security-levels/) the session satisfies (`basic`, `mfa`
or `strong`) and `amr` lists the methods used. Apps can ask for a higher level with `acr_values`; they
can never get a lower one than the client's `level`.

**Key on `sub`, not the username.** `sub` survives renames; usernames can change.

## Public clients and PKCE

Single-page and mobile apps that can't keep a secret are public clients:

```yaml
clients:
  mobile-app:
    public: true # same as token_auth_method: none
    redirect_uris: [com.example.app:/oauth2redirect]
    allowed_groups: ['*']
```

Public clients must use PKCE with S256. Confidential clients may use it too, and should.

## Logout

- **RP-initiated logout:** send people to the end-session endpoint; they come back to one of
  `post_logout_redirect_uris` (default: the client's `url`). Signing out from an app also ends the idp
  session and tells the other apps.
- **Back-channel logout:** set `backchannel_logout_uri` and idp calls it when someone signs out, is
  disabled or deleted, loses access to the app, or has a session revoked.

## Refresh tokens

Requested with the `offline_access` scope. They last 30 days; access and
ID tokens last 10 minutes.

## Secrets

The secret is `HMAC(master key, client ID, generation)`: nothing is stored, and it's identical after a
restore. **Rotate** on the app's admin page; the previous secret keeps working for 24 hours while you
update the app. To use a secret you manage yourself, set `secret: { file: … }`, `{ env: … }` or
`{ hash: … }`. `secret_prefix: true` prefixes derived secrets with `idp_` so secret scanners recognise
them.

## Moving from another identity provider

Keep the old client ID with `client_id:` and, if the app stored the old one somewhere, list it in
`previous_ids`. The app's own user accounts are matched however the app matches them (usually email or
username), so check that before switching a production app.
