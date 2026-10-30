---
title: Sessions
description: Session lifetimes, remember me, cookies, signing out and back-channel logout.
---

Sessions are long on purpose: [security levels](/concepts/security-levels/), not session length, decide
when people need to verify again.

| | Default | Setting |
| --- | --- | --- |
| Idle timeout | 14 days | `sessions.idle` |
| Absolute lifetime | 90 days | `sessions.absolute` |
| Access and ID tokens | 10 minutes | fixed |
| Refresh tokens | 30 days | fixed |

"Remember me" unticked gives a browser session that ends when the browser closes.

## Cookies

- The portal session is a host-only `__Host-` cookie on idp's own host: `Secure`, `HttpOnly`,
  `SameSite=Lax`.
- Forward auth uses a separate cookie on the parent domain (e.g. `.home.example`) so every app under it
  sees it. It holds a short-lived token tied to the portal session, so signing out or revoking the session
  ends both. See [forward-auth domains](/guides/forward-auth/#domains-and-cookies).

## Signing out

People see their sessions under **Security** and can sign out one device or everywhere. Signing out
everywhere (or of other devices), an admin's MFA reset, and a password or passkey reset also revoke the
apps' refresh tokens, so apps can't quietly renew access. A refresh is also refused when the session no
longer meets the client's level or `max_age`. Signing out of
idp, being disabled or deleted, losing access to an app (that app only) and a session revoked from the
portal all fire **back-channel logout** to clients that set `backchannel_logout_uri`. Forward-auth apps get
the same effect for free, because every request is checked.

## Live updates

The portal and admin stay current over Server-Sent Events (`/api/events`): when something changes
(apps, memberships, a sign-out), open pages refetch. Streams are per person, authenticated by cookie, with
a heartbeat every 25 seconds and at most 10 per person. If your proxy buffers responses, make sure it
passes `text/event-stream` through (idp sends `X-Accel-Buffering: no` for nginx).
