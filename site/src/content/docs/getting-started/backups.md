---
title: Back up /data
description: What to back up, how to take a consistent snapshot, and how to restore it.
---

Everything idp knows lives in two places:

- **`config.d/`**: your YAML. Keep it in git or back it up like any other config.
- **`/data`** (`IDP_DATA_DIR`): `idp.db` (people, groups, passkeys, sessions, audit log, client secret
  generations, OIDC signing keys) and `master.key`.

`master.key` is the root of every secret idp derives or encrypts: client secrets, TOTP secrets, webhook
secrets, LDAP service passwords, cookies. Restore the database with a _different_ key and every client
secret changes and encrypted factors stop working. Back the key up with the database, or keep it outside
`/data` with `IDP_MASTER_KEY_FILE` (e.g. a Docker secret) and back that up separately.

## Taking a backup

```sh
docker exec idp idp backup --out /data/backups/idp-$(date +%F).tar.gz
```

`idp backup` uses SQLite's online backup API, so it is consistent and safe while idp is running. The
archive holds `idp.db`, `master.key` (only when the key lives in the data dir) and a small `backup.json`
manifest. `--out` also takes a `.tar` file, a directory, or `-` for stdout:

```sh
docker exec idp idp backup --out - > idp-backup.tar.gz
```

:::caution
The archive can decrypt everything: store it like a password database (encrypted, off the host). Don't
copy `idp.db` with `cp` while idp runs; the write-ahead log (`idp.db-wal`) may hold recent changes.
:::

## Restoring

1. Stop idp (`docker compose stop idp`). Restoring under a running server is not supported.
2. Restore into the data dir:

   ```sh
   docker compose run --rm -v "$PWD/idp-backup.tar.gz:/restore.tar.gz:ro" idp idp restore /restore.tar.gz
   ```

   `idp restore` refuses a data dir that already has files; add `--force` to replace the database (and
   `master.key`, if the backup has one). Before touching the data dir it runs SQLite's integrity check on
   the backup and refuses one from a newer idp than the one running.

3. If the backup has no `master.key` (you use `IDP_MASTER_KEY` or `IDP_MASTER_KEY_FILE`), make sure that
   variable holds the same key as when the backup was taken.
4. Start idp. It applies any newer database migrations on start.

After a restore, people stay signed in (sessions are in the database), passkeys and TOTP keep working,
and client secrets are identical, so apps don't need reconfiguring. Changes made after the backup are
lost: people who signed up later need inviting again, and factors added later are gone.

## Restore drill

Try it once before you need it, against a scratch data dir:

```sh
docker exec idp idp backup --out /data/drill.tar.gz
docker run --rm -v idp-data:/data:ro -v idp-drill:/drill -e IDP_DATA_DIR=/drill \
  ghcr.io/idp-dev/idp idp restore /data/drill.tar.gz
docker run --rm -v ./config:/config:ro -v idp-drill:/data ghcr.io/idp-dev/idp idp users list
docker run --rm -v ./config:/config:ro -v idp-drill:/data ghcr.io/idp-dev/idp idp secret show <client>
docker volume rm idp-drill
```

The people list and the client secret should match `idp users list` and `idp secret show <client>` on
the live instance. (`secret show` is audit-logged.)
