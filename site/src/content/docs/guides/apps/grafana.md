---
title: Grafana
description: Example — sign in to Grafana with idp and map an idp group to Grafana's Admin role.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see
[Any OIDC app](/guides/apps/oidc/)); app settings change between versions, so check the app's own
documentation if something doesn't match.
:::

## idp

```yaml title="config.d/apps.yaml"
clients:
  grafana:
    url: https://grafana.home.example
    redirect_uris: [https://grafana.home.example/login/generic_oauth]
    allowed_groups: [admins, family]
    level: mfa
    category: Tools
```

Get the secret: `docker exec idp idp secret show grafana`.

## Grafana

Grafana's generic OAuth, as environment variables in its Compose service:

```yaml title="compose.yaml (grafana service)"
environment:
  GF_SERVER_ROOT_URL: https://grafana.home.example
  GF_AUTH_GENERIC_OAUTH_ENABLED: 'true'
  GF_AUTH_GENERIC_OAUTH_NAME: idp
  GF_AUTH_GENERIC_OAUTH_CLIENT_ID: grafana
  GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET: ${GRAFANA_OIDC_SECRET}
  GF_AUTH_GENERIC_OAUTH_SCOPES: openid profile email groups
  GF_AUTH_GENERIC_OAUTH_AUTH_URL: https://id.home.example/oidc/auth
  GF_AUTH_GENERIC_OAUTH_TOKEN_URL: https://id.home.example/oidc/token
  GF_AUTH_GENERIC_OAUTH_API_URL: https://id.home.example/oidc/me
  GF_AUTH_GENERIC_OAUTH_USE_PKCE: 'true'
  GF_AUTH_GENERIC_OAUTH_LOGIN_ATTRIBUTE_PATH: preferred_username
  GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH: contains(groups[*], 'admins') && 'Admin' || 'Viewer'
```

The role mapping reads the `groups` claim. Because idp only releases the groups in `allowed_groups` by
default, the group you map (`admins` here) must be one of them.

To skip Grafana's own login form, add `GF_AUTH_OAUTH_AUTO_LOGIN: 'true'`.
