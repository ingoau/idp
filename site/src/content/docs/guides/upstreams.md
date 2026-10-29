---
title: Upstream sign-in
description: Sign in with GitHub or any OpenID Connect provider, with allow rules, account linking and group sync.
---

People can sign in with GitHub or any OpenID Connect provider (a school or work account, another
identity provider). Allow rules decide who gets in; group sync can map upstream teams onto your groups.

## GitHub

1. Create an OAuth app at **GitHub → Settings → Developer settings → OAuth Apps**:
   - Homepage URL: `https://id.home.example`
   - Authorization callback URL: `https://id.home.example/upstream/github/callback`
2. Add it to config, with the secret in a file or environment variable:

```yaml title="config.d/upstreams.yaml"
upstreams:
  github:                      # the key is part of the callback URL
    type: github
    client_id: Iv1.0123456789abcdef
    client_secret: { file: /run/secrets/github }
    allow: { orgs: [hackclub-cbr] }
    create_accounts: true      # off by default
    default_groups: [members]
    group_sync:
      resync_after: 1d
      map:
        - { team: hackclub-cbr/organisers, group: organisers }
        - { org: hackclub-cbr, group: members }
```

Org and team rules need the `read:org` scope, which idp requests automatically when you use them. If the
organisation restricts third-party access, an owner has to approve the OAuth app.

## Any OpenID Connect provider

Register a client at the provider with the redirect URI `https://id.home.example/upstream/<key>/callback`,
then:

```yaml
upstreams:
  school:
    type: oidc
    name: School account
    issuer: https://login.example.edu
    client_id: idp
    client_secret: { env: SCHOOL_OIDC_SECRET }
    allow: { email_domains: [example.edu] }
    claims: { username: preferred_username, groups: groups }
    group_sync:
      map:
        - { claim_value: staff, group: staff }
```

## Who gets in

**Allow rules** are alternatives; matching any one is enough: `email_domains`, `emails` (verified
emails only), `orgs` and `teams` (GitHub), or `any: true`.

Then:

1. If the upstream identity is already **linked** to an account, that account signs in.
2. Otherwise, if the upstream's verified email matches an account, it's linked and signs in.
3. Otherwise, with `create_accounts: true` (and an explicit allow rule), a new account is created in
   `default_groups`.
4. Otherwise the sign-in is refused, and the screen keeps "New here? Ask for an invite".

People can link and unlink providers under **Security**. An upstream sign-in counts as `basic` unless
you set `trust_level`; apps that need `mfa` still ask for a passkey or second factor.

## Group sync

`group_sync.map` turns upstream teams, orgs or claim values into memberships of your groups. They are
recalculated at each upstream sign-in, marked as synced, read-only in the UI, and removed when upstream
removes them or you delete the mapping. Unlinking a provider drops the memberships it synced.

With `resync_after`, idp re-checks after that long: the next page load bounces silently through the
provider (GitHub redirects instantly once authorised); if the provider needs interaction, people see a
"Re-confirm with GitHub" page. Background requests keep the current memberships for an hour past
`resync_after`, then get `401`. Failing the allow rule at resync ends the session and signs the person out
of apps.
