# Reverse proxies

idp listens on plain HTTP (`:8080`) and expects a proxy in front for HTTPS. It trusts no proxy by
default: `X-Forwarded-*` is read only from `server.trusted_proxies` (IPs, CIDRs, or the shorthands
`loopback` and `private`). Behind Cloudflare Tunnel set `server.client_ip_header: CF-Connecting-IP`.

```yaml
server:
  trusted_proxies: [private] # proxy on the same Docker network
```

`loopback` is `127.0.0.0/8` and `::1`; `private` is loopback plus `10/8`, `172.16/12`, `192.168/16`
and `fc00::/7`. An invalid entry is a config error.

**What trusting the proxy gets you.** Sign-in and forms work without it: idp's public origin always
comes from config (the configured URL whose host matches the request's `Host`, among `server.url`,
`server.next_url`, `server.previous_urls` and `forward_auth.domains`; otherwise `server.url`). A
trusted proxy's `X-Forwarded-Host`/`-Proto` can only pick among those hosts, never invent one. Without
trusting the proxy you lose:

- the real client IP: every request shows as the proxy's address, in rate limits and the audit log;
- forward auth: `/verify` needs the proxy's `X-Forwarded-Host`/`-Uri`/`-Proto`/`-Method`.

When forwarding headers arrive from a peer that isn't trusted, idp logs one warning per peer, and the
admin overview (and the setup wizard's "Your real IP comes through" check) shows the peer, how many
requests it sent, and the exact line to paste, plus a wider range to use if the proxy's IP changes.

**`private` trusts your whole LAN.** Any device on a private range can then send its own
`X-Forwarded-For` and pick the client IP idp sees, which feeds rate limiting and the audit log. If
untrusted devices share the network, list exactly your proxy's address (for example `[172.18.0.2]`),
and make the proxy overwrite, not append to, `X-Forwarded-For`.

**Upgrading:** older versions trusted loopback and private ranges by default. If you relied on that,
add `trusted_proxies: [private]` (or your proxy's address) to keep real client IPs and forward auth.

Forward auth: the proxy asks `GET /verify` on every request. idp answers `200` with identity headers
(`Remote-User`, `Remote-Groups`, `Remote-Email`, `Remote-Name`, `Remote-User-Id`), `302` to sign in,
or `403`. Each protected host needs a `forward_auth` rule in config and must sit under a
`forward_auth.domains` entry so it receives the sign-in cookie.

## Caddy

```caddy
id.home.example {
	reverse_proxy idp:8080
}
app.home.example {
	forward_auth idp:8080 {
		uri /verify
		copy_headers Remote-User Remote-Groups Remote-Email Remote-Name Remote-User-Id
	}
	reverse_proxy app:80
}
```

## Traefik

```yaml
http:
  middlewares:
    idp:
      forwardAuth:
        address: http://idp:8080/verify
        trustForwardHeader: true
        authResponseHeaders: [Remote-User, Remote-Groups, Remote-Email, Remote-Name, Remote-User-Id]
```

Attach with the label `traefik.http.routers.app.middlewares=idp@file` (or `@docker` when defined by labels).

## nginx

```nginx
location = /idp-verify {
	internal;
	proxy_pass http://idp:8080/verify/nginx;
	proxy_pass_request_body off;
	proxy_set_header Content-Length "";
	proxy_set_header X-Original-URL $scheme://$http_host$request_uri;
	proxy_set_header X-Forwarded-For $remote_addr;
}
location / {
	auth_request /idp-verify;
	auth_request_set $user $upstream_http_remote_user;
	auth_request_set $groups $upstream_http_remote_groups;
	proxy_set_header Remote-User $user;
	proxy_set_header Remote-Groups $groups;
	error_page 401 =302 https://id.home.example/fa/start?rd=$scheme://$http_host$request_uri;
	proxy_pass http://app:80;
}
```

## Nginx Proxy Manager

In the proxy host's _Advanced_ tab, paste the nginx `location = /idp-verify` block and add
`auth_request /idp-verify;` plus the `error_page 401` line inside a custom `location /`.

## Hairpin DNS

Apps on the same server must reach idp's public address for discovery and token calls. If your router
doesn't loop back, add a local DNS record pointing at the proxy, or in Compose:
`extra_hosts: ["id.home.example:host-gateway"]`. The setup wizard tests this.
