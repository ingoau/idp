---
title: Moving to a new domain
description: Change idp's address without stranding passkeys or breaking apps.
---

Passkeys are bound to a domain, and apps are bound to idp's issuer URL, so moving idp to a new address is
a **hard cutover for apps and a guided migration for passkeys**.

:::tip[Maybe you don't need this]
If the new address is under the same registrable domain and `auth.rp_id` already covers both (e.g.
`rp_id: home.example` for `id.home.example` → `auth.home.example`), passkeys carry over and only the apps
need the new issuer.
:::

## 1. Prepare

Point the new hostname at idp in your proxy, then set `next_url`:

```yaml
server:
  url: https://id.old.example
  next_url: https://id.new.example
```

The new host is live, but the old one is still the issuer, so apps keep working. When people sign in on
the old host, the portal asks them to add a passkey for the new address through a short handoff. Admins see
progress on the migration dashboard, and can send reminder emails.

## 2. Cut over

Swap the addresses and keep the old one in `previous_urls`:

```yaml
server:
  url: https://id.new.example
  previous_urls: [https://id.old.example]
```

The new host is now the issuer. Update each app's issuer / discovery URL (OIDC endpoints are
`https://id.new.example/oidc/…`). A checklist lists every client and ticks it off on its first login
against the new issuer. Forward-auth hosts need the new [cookie domain](/guides/forward-auth/#domains-and-cookies)
if the parent domain changed.

## 3. Grace

The old host now only serves handoffs. People with a passkey for the old address sign in there and are
sent to the new host with a one-time handoff code (single use, valid about 60 seconds, bound to the
sign-in, sent by `POST`), where they add a new passkey. Where browsers support WebAuthn related origins,
`/.well-known/webauthn` lists the old and new origins so existing passkeys can work directly.

## 4. Close out

The dashboard shows who has moved, with passkey-only people highlighted, and offers bulk setup links and
reminders. Removing `previous_urls` warns with the number of passkey-only people who haven't moved; they
can still get back in through the normal recovery paths (a setup link from an admin).
