---
title: Webhooks
description: Signed HTTP callbacks for sign-ups, memberships, join requests and new factors.
---

Webhooks tell other systems what happened: post to a chat, provision accounts, alert on new factors.

```yaml title="config.d/webhooks.yaml"
webhooks:
  alerts:
    url: https://ntfy.home.example/idp
    events: [user.created, group.join_requested, factor.added]
    secret: { file: /run/secrets/idp-webhook }
```

Leave `events` out (or use `["*"]`) to receive everything.

## Events

| Event                                           | When                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `user.created`                                  | An account was created (invite, admin, import, upstream)                   |
| `user.disabled`, `user.enabled`, `user.deleted` | An admin changed an account                                                |
| `user.signed_in`                                | Someone signed in                                                          |
| `group.member_added`, `group.member_removed`    | A membership changed                                                       |
| `group.join_requested`                          | Someone asked to join a group                                              |
| `factor.added`, `factor.removed`                | A passkey, password, authenticator or recovery codes were added or removed |

## Delivery

Each event is a `POST` with a JSON body:

```json
{
	"id": "k3J9xQ2mZb7a",
	"event": "group.member_added",
	"at": "2026-10-30T09:12:44.120Z",
	"data": {
		"actor": "Ingo Wolf",
		"target": { "type": "user", "id": "…", "name": "sam" },
		"…": "event details"
	}
}
```

and these headers:

| Header            | Value                                                                         |
| ----------------- | ----------------------------------------------------------------------------- |
| `X-Idp-Event`     | the event name                                                                |
| `X-Idp-Delivery`  | the delivery ID (same as `id`; use it to de-duplicate)                        |
| `X-Idp-Timestamp` | Unix seconds                                                                  |
| `X-Idp-Signature` | `sha256=` + hex HMAC-SHA256 of `<timestamp>.<body>` with the webhook's secret |

Deliveries are queued in the database and retried with exponential backoff for up to 24 hours. The admin
**Activity → Webhook deliveries** page shows each attempt.

## Verifying signatures

Without `secret`, idp signs with a secret derived from the master key that isn't shown anywhere yet, so
set your own (`{ file: … }` or `{ env: … }`) if the receiver checks signatures:

```js
import crypto from 'node:crypto';

function verify(req, rawBody, secret) {
	const ts = req.headers['x-idp-timestamp'];
	const expected =
		'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
	const given = req.headers['x-idp-signature'] ?? '';
	const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
	return (
		fresh &&
		given.length === expected.length &&
		crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
	);
}
```
