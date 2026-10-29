---
title: Forgejo & Gitea
description: Example — an OpenID Connect authentication source in Forgejo or Gitea, with an admin group.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see
[Any OIDC app](/guides/apps/oidc/)); app settings change between versions, so check the app's own
documentation if something doesn't match.
:::

Forgejo and Gitea add OpenID Connect as an _authentication source_. Its name becomes part of the
callback URL, so pick it first; here it's `idp`.

## idp

```yaml title="config.d/apps.yaml"
clients:
  forgejo:
    url: https://git.home.example
    redirect_uris: [https://git.home.example/user/oauth2/idp/callback]
    allowed_groups: [admins, developers]
    level: mfa
    icon: forgejo
```

## Forgejo / Gitea

**Site administration → Identity & access → Authentication sources → Add authentication source**:

| Field                                     | Value                                                      |
| ----------------------------------------- | ---------------------------------------------------------- |
| Authentication type                       | OAuth2                                                     |
| Authentication name                       | `idp`                                                      |
| OAuth2 provider                           | OpenID Connect                                             |
| Client ID (key)                           | `forgejo`                                                  |
| Client secret                             | `docker exec idp idp secret show forgejo`                  |
| OpenID Connect auto discovery URL         | `https://id.home.example/.well-known/openid-configuration` |
| Additional scopes                         | `groups`                                                   |
| Claim name providing group names          | `groups`                                                   |
| Group claim value for administrator users | `admins`                                                   |

Or from the shell (Forgejo shown; Gitea's command is the same with `gitea`):

```sh
forgejo admin auth add-oauth --name idp --provider openidConnect \
  --key forgejo --secret "$SECRET" \
  --auto-discover-url https://id.home.example/.well-known/openid-configuration \
  --scopes "openid profile email groups" \
  --group-claim-name groups --admin-group admins
```

Existing accounts are linked by the person signing in once and confirming with their old password, or
automatically, depending on the `[oauth2_client]` `ACCOUNT_LINKING` setting.
