---
title: Importing people
description: Bring people, emails and group memberships over from Authelia, LLDAP or authentik.
---

`idp import` copies people, their emails and group memberships from another identity provider. Password
hashes and passkeys are **not** imported: every imported person gets a setup link to create a passkey (or
password) in idp.

Always start with `--dry-run`.

## Authelia

From Authelia's file backend (`users_database.yml`), mounted into the container:

```sh
docker exec idp idp import authelia /config/users_database.yml --dry-run
docker exec idp idp import authelia /config/users_database.yml --csv /data/setup-links.csv
```

## LLDAP

Over LLDAP's GraphQL API:

```sh
docker exec -e LLDAP_PASSWORD=… idp idp import lldap --url http://lldap:17170 --user admin --dry-run
```

## authentik

Over authentik's REST API, with an API token (**Directory → Tokens**):

```sh
docker exec -e AUTHENTIK_TOKEN=… idp idp import authentik --url https://auth.home.example --dry-run
```

## Options

| Option               |                                                                   |
| -------------------- | ----------------------------------------------------------------- |
| `--dry-run`          | Show what would be imported, change nothing                       |
| `--csv <file>`       | Write username, email, groups and setup link per person to a CSV  |
| `--email`            | Email each person their setup link (needs [SMTP](/guides/email/)) |
| `--include-disabled` | Also import accounts that are disabled in the source              |

Setup links are also available per person in the admin UI.

## Groups

Groups are config, so the importer doesn't create them in the database. Groups that don't exist yet are
written to `config.d/imported-groups.yaml` (or printed to copy, if config is read-only). Review them, add
permissions, and move them wherever you like.

## Switching apps over

People keep their app accounts if the app matches users the same way after the switch (usually by email
or username). For OIDC apps, keep the old client IDs with `client_id:` so you only change the issuer and
secret; see [Any OIDC app](/guides/apps/oidc/#moving-from-another-identity-provider).
