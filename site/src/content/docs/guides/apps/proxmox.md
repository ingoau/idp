---
title: Proxmox VE
description: Example — an OpenID Connect realm in Proxmox VE.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see
[Any OIDC app](/guides/apps/oidc/)); app settings change between versions, so check the app's own
documentation if something doesn't match.
:::

Proxmox VE redirects back to the address you opened the web UI on (scheme, host and port), so that's the
redirect URI.

## idp

```yaml title="config.d/apps.yaml"
clients:
  proxmox:
    url: https://pve.home.example:8006
    redirect_uris: [https://pve.home.example:8006]
    allowed_groups: [admins]
    level: strong
    category: Tools
```

`level: strong` means a passkey (or a security key plus another factor) within the last 15 minutes, which
suits a hypervisor.

## Proxmox VE

**Datacenter → Permissions → Realms → Add → OpenID Connect Server**:

| Field            | Value                                     |
| ---------------- | ----------------------------------------- |
| Issuer URL       | `https://id.home.example`                 |
| Realm            | `idp`                                     |
| Client ID        | `proxmox`                                 |
| Client key       | `docker exec idp idp secret show proxmox` |
| Username claim   | `username` (uses `preferred_username`)    |
| Autocreate users | on                                        |
| Scopes           | `openid email profile`                    |

Autocreated users have no permissions in Proxmox until you grant them (**Datacenter → Permissions**),
e.g. to `alice@idp`. Keep a local `root@pam` login for emergencies.
