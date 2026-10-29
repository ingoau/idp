---
title: Jellyfin (LDAP)
description: Example — Jellyfin's LDAP plugin against idp's read-only directory, with app passwords.
---

:::note[Example]
This page shows one working way to connect the app. The idp side is generic (see [LDAP](/guides/ldap/));
plugin settings change between versions, so check the plugin's own documentation if something doesn't
match.
:::

Jellyfin's TV and mobile apps can't do a browser sign-in, so it's a good fit for LDAP. People sign in to
Jellyfin with their username and an **app password** they create in idp, never their real password.

## idp

```yaml title="config.d/ldap.yaml"
ldap:
  enabled: true
  base_dn: dc=home,dc=example
  listeners:
    plain: { port: 3890 } # only on the internal Docker network

clients:
  jellyfin:
    type: ldap
    allowed_groups: [family, admins]
    service_account:
      can_see: { groups: [family, admins] }
    category: Media
```

Read the service account's bind DN and password:

```sh
$ docker exec idp idp secret show jellyfin
bind_dn        uid=jellyfin,ou=service,dc=home,dc=example
password       …
```

Keep idp and Jellyfin on the same Docker network and don't publish port 3890. For LDAPS, add an
`ldaps` listener with a certificate (see [LDAP](/guides/ldap/)).

## Jellyfin

Install the **LDAP Authentication** plugin (Dashboard → Plugins → Catalog), restart, then open its
settings:

| Setting                   | Value                                               |
| ------------------------- | --------------------------------------------------- |
| LDAP server               | `idp` (the container name)                          |
| LDAP port                 | `3890`                                              |
| Secure LDAP / StartTLS    | off for the plain listener                          |
| LDAP bind user            | `uid=jellyfin,ou=service,dc=home,dc=example`        |
| LDAP bind user password   | from `idp secret show jellyfin`                     |
| LDAP base DN for searches | `ou=people,dc=home,dc=example`                      |
| LDAP search filter        | `(memberOf=cn=family,ou=groups,dc=home,dc=example)` |
| LDAP search attributes    | `uid, mail, displayName`                            |
| LDAP UID attribute        | `uid`                                               |
| LDAP username attribute   | `uid`                                               |
| LDAP admin filter         | `(memberOf=cn=admins,ou=groups,dc=home,dc=example)` |
| Enable user creation      | on                                                  |

Use **Save and test LDAP server settings** and the filter tests in the plugin before saving.

## Signing in

Each person opens **Security → App passwords** in idp, creates one for Jellyfin, and uses it with their
username in every Jellyfin client. App passwords are shown once, can be revoked any time, and show when
they were last used.
