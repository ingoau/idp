---
title: Environment variables
description: Settings that come from the environment rather than config.d.
---

Almost everything is in [config](/reference/configuration/). The environment holds where things live,
the master key, and process settings.

| Variable | Default (image) | |
| --- | --- | --- |
| `IDP_CONFIG_DIR` | `/config/config.d` | Directory of YAML config files |
| `IDP_DATA_DIR` | `/data` | Database, `master.key` (if generated) and icon cache |
| `IDP_MASTER_KEY_FILE` | — | File holding the master key (hex or base64url, at least 32 bytes), e.g. a Docker secret. Checked first |
| `IDP_MASTER_KEY` | — | The master key itself. Used when `IDP_MASTER_KEY_FILE` isn't set. Without either, `/data/master.key` is created on first start |
| `PORT` | `8080` | HTTP port |
| `HOST` | `0.0.0.0` | Address to listen on. Keep loopback in it: the container health check probes `127.0.0.1:$PORT` |
| `IDP_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`. Logs are structured JSON. The CLI defaults to `warn` |
| `IDP_TEMPLATES_DIR` | `/config/templates` | [Email templates](/guides/email/#templates) (default: `templates/` next to the config dir) |
| `IDP_ICON_BASE` | `https://cdn.jsdelivr.net/gh/selfhst/icons` | Where the server fetches app icons from; point it at a mirror |
| `IDP_UPDATE_REPO` | `idp-dev/idp` | GitHub repository the update check looks at |
| `IDP_VERSION` | the version in `package.json` | Overrides the version reported in `/health`, the admin and the CLI (release images set it to the tag) |
| `TZ` | — | Time zone for logs and dates in emails |
| `NO_COLOR` | — | Plain CLI output |
| `NODE_ENV` | `production` | Leave as is |

idp sets SvelteKit's `BODY_SIZE_LIMIT=2M` itself, and its public address (for CSRF checks, cookies and
redirects) always comes from config: the configured URL matching the request's host, else `server.url`.
`ORIGIN`, `PROTOCOL_HEADER` and `HOST_HEADER` are ignored; to fix a wrong address, fix `server.url` (or
`next_url`, `previous_urls`, `forward_auth.domains`). Forwarded headers are only read from
[`server.trusted_proxies`](/reference/configuration/#server).

## Secrets from files

Config values that are secrets take a reference instead of the value, so they can live in Docker secrets:

```yaml
smtp:
  password: { file: /run/secrets/smtp }
upstreams:
  github:
    client_secret: { env: GITHUB_CLIENT_SECRET }
```

## Development

`pnpm dev` uses `dev/config.d` and `dev/data` when `IDP_CONFIG_DIR` / `IDP_DATA_DIR` aren't set, and
`IDP_DEV_URL` (default `http://localhost:5173`) as the public URL when config has none.
