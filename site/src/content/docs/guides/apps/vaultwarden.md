---
title: Vaultwarden
description: Example — Vaultwarden's SSO with idp. The master password still decrypts the vault.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see
[Any OIDC app](/guides/apps/oidc/)); app settings change between versions, so check the app's own
documentation if something doesn't match.
:::

Recent Vaultwarden releases support signing in with OpenID Connect. SSO replaces the login step only:
people still unlock their vault with their master password, because that's what encrypts it.

## idp

```yaml title="config.d/apps.yaml"
clients:
  vaultwarden:
    url: https://vault.home.example
    redirect_uris: [https://vault.home.example/identity/connect/oidc-signin]
    allowed_groups: [family]
    level: strong
    category: Tools
```

## Vaultwarden

```yaml title="compose.yaml (vaultwarden service)"
environment:
  DOMAIN: https://vault.home.example
  SSO_ENABLED: 'true'
  SSO_AUTHORITY: https://id.home.example
  SSO_CLIENT_ID: vaultwarden
  SSO_CLIENT_SECRET: ${VAULTWARDEN_OIDC_SECRET}
  SSO_SCOPES: email profile
  SSO_PKCE: 'true'
```

Vaultwarden links accounts by email, so people need a verified email in idp that matches their
Vaultwarden account. Keep `SSO_ONLY` off until everyone has signed in once with SSO.
