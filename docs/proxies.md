# Reverse proxies

idp listens on plain HTTP (`:8080`) and expects a proxy in front for HTTPS. It trusts `X-Forwarded-*`
only from `server.trusted_proxies` (default: loopback and private ranges, which covers a proxy on the
same Docker network). Behind Cloudflare Tunnel set `server.client_ip_header: CF-Connecting-IP`.

**The default trusts your whole LAN.** Any device on a private range (`10/8`, `172.16/12`,
`192.168/16`, `fc00::/7`) can send its own `X-Forwarded-For` and pick the client IP idp sees, which
feeds rate limiting and the audit log. That is the trade-off for working out of the box behind a
proxy on the same Docker network. If untrusted devices share the network, set
`server.trusted_proxies` to exactly your proxy's address (for example `[172.18.0.2]`), and make the
proxy overwrite, not append to, `X-Forwarded-For`.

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
