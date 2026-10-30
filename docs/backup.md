# Backup and restore

Moved to the documentation site:
[Back up /data](https://idp-dev.github.io/idp/getting-started/backups/)
(source: [`site/src/content/docs/getting-started/backups.md`](../site/src/content/docs/getting-started/backups.md)).

In short: `docker exec idp idp backup --out - > idp-backup.tar.gz` writes a consistent snapshot of the
database and `master.key` to a file on the host. Store it like a password database.
