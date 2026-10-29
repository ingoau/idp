---
title: Immich
description: Example — Immich OAuth with idp, including the mobile app and storage quotas from an attribute.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see
[Any OIDC app](/guides/apps/oidc/)); app settings change between versions, so check the app's own
documentation if something doesn't match.
:::

## idp

Immich needs its web callback and the mobile app's custom scheme. An attribute can drive each person's
storage quota:

```yaml title="config.d/apps.yaml"
attributes:
  quota_gb: { type: int, default: 50, claim: immich_quota, unit: GB }

clients:
  immich:
    url: https://photos.home.example
    redirect_uris:
      - https://photos.home.example/auth/login
      - https://photos.home.example/user-settings
      - app.immich:///oauth-callback
    allowed_groups: [family]
    level: basic
    consent: false
    attributes: [quota_gb]
    category: Media
```

## Immich

**Administration → Settings → Authentication settings → OAuth**:

| Field               | Value                                             |
| ------------------- | ------------------------------------------------- |
| Issuer URL          | `https://id.home.example`                         |
| Client ID           | `immich`                                          |
| Client secret       | `docker exec idp idp secret show immich`          |
| Scope               | `openid email profile`                            |
| Storage quota claim | `immich_quota` (the attribute's `claim`)          |
| Auto register       | on, if everyone in `family` should get an account |
| Auto launch         | optional: skip Immich's login page                |

If sign-in fails at the token step, set Immich's token endpoint auth method and the client's
`token_auth_method` to the same value (`client_secret_basic` or `client_secret_post`).

Immich matches existing users by email, so make sure people's emails in idp match their Immich accounts
before switching.
