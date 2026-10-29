---
title: LDAP
description: A read-only, LLDAP-compatible directory for apps that only speak LDAP.
---

Some apps (media servers, NAS software, mail servers) only know LDAP. idp includes a small read-only LDAP
server with the same people and groups as everything else. It's off by default.

```yaml title="config.d/ldap.yaml"
ldap:
  enabled: true
  base_dn: dc=home,dc=example
  dn_attribute: uid # or entryUUID for rename-proof DNs
  listeners:
    plain: { port: 3890 } # internal Docker network only
    ldaps: { port: 6360, cert: /run/secrets/ldap.crt, key: /run/secrets/ldap.key }
```

The default `base_dn` is built from `server.url`'s host (`id.home.example` → `dc=id,dc=home,dc=example`);
setting it explicitly is clearer.

## Directory layout

It follows LLDAP's layout, so guides written for LLDAP usually work unchanged:

| Entry            | DN                                   | Attributes                                                                                                                                              |
| ---------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| People           | `uid=<username>,ou=people,<base_dn>` | `uid`, `cn`, `sn`, `givenName`, `displayName`, `mail`, `entryUUID`, `memberOf`; object classes `inetOrgPerson`, `posixAccount`, `mailAccount`, `person` |
| Groups           | `cn=<group>,ou=groups,<base_dn>`     | `cn`, `member`, `uniqueMember`, `entryUUID`; object classes `groupOfUniqueNames`, `groupOfNames`                                                        |
| Service accounts | `uid=<client>,ou=service,<base_dn>`  | bind only, not listed in searches                                                                                                                       |

With `dn_attribute: entryUUID`, people's DNs are `entryUUID=<uuid>,ou=people,<base_dn>`, which never
change when someone is renamed.

## LDAP clients and service accounts

Each app that uses LDAP is a client with `type: ldap`:

```yaml
clients:
  jellyfin:
    type: ldap
    allowed_groups: [family, admins] # who may bind
    service_account:
      can_see: { groups: [family, admins], attributes: [jellyfin_admin] }
```

The client's service account binds as `uid=jellyfin,ou=service,<base_dn>` with a derived password:

```sh
docker exec idp idp secret show jellyfin
```

It sees only the groups in `can_see.groups` (`["*"]` for all) and their members, and only the attributes
in `can_see.attributes`. Without `service_account`, it uses the client's `allowed_groups` and
`attributes`.

## How people bind

People bind with their username and an **app password** for that client, never their account password.
They create it under **Security → App passwords**; it's shown once, revocable, and shows when it was last
used. App passwords count as `basic`, so an LDAP client with a higher `level` rejects them unless it sets
`allow_app_passwords_above_basic: true`. Failed binds are rate limited like any other sign-in.

## Security

- Keep the plain listener on an internal network; publish only LDAPS if anything outside Docker needs it.
- Only simple binds are accepted; anonymous binds are refused.
- The directory is read-only: there are no writes and no password changes over LDAP.
