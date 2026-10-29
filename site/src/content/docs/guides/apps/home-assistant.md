---
title: Home Assistant
description: Example — Home Assistant has no built-in OpenID Connect; use a community integration or forward auth.
---

:::caution[Not built in]
Home Assistant core only supports its own login methods. Signing in with OpenID Connect needs a community
integration (for example [hass-oidc-auth](https://github.com/christiaangoossens/hass-oidc-auth), installed
with HACS). The integration's own documentation is authoritative; the snippets below are an example.
:::

## idp

```yaml title="config.d/apps.yaml"
clients:
  home-assistant:
    url: https://ha.home.example
    redirect_uris: [https://ha.home.example/auth/oidc/callback]
    allowed_groups: [family]
    level: mfa
    public: true              # the integration uses PKCE without a secret by default
    category: Home
```

## Home Assistant (with hass-oidc-auth)

```yaml title="configuration.yaml"
auth_oidc:
  client_id: home-assistant
  discovery_url: https://id.home.example/.well-known/openid-configuration
```

Check the integration's documentation for the exact callback path, how it maps groups to Home Assistant
admins, and how the companion apps sign in. Home Assistant must be able to reach idp's public address
from its container ([hairpin DNS](/reference/troubleshooting/#apps-cant-reach-idp-hairpin-dns)).

## Why not forward auth?

Putting Home Assistant behind [forward auth](/guides/forward-auth/) protects the web UI, but the companion
apps and API clients use Home Assistant's own tokens and won't get through a sign-in redirect. If you do
it anyway, `bypass` the API paths and keep Home Assistant's own login as the real gate.
