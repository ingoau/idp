# OpenID conformance

idp is tested with the [OpenID Foundation conformance suite](https://gitlab.com/openid/conformance-suite)
(the published `latest` images, October 2026) as an OpenID Provider with static clients,
`client_secret_basic` (and `client_secret_post` for the test that needs it), `response_type=code`
and discovery.

## Results

| Plan                                                            | Modules | Passed | Review | Warning | Skipped | Failed |
| --------------------------------------------------------------- | ------- | ------ | ------ | ------- | ------- | ------ |
| `oidcc-basic-certification-test-plan` (Basic OP)                | 36      | 25     | 4      | 3       | 4       | 0      |
| `oidcc-config-certification-test-plan` (Config OP)              | 1       | 1      | 0      | 0       | 0       | 0      |
| `oidcc-rp-initiated-logout-certification-test-plan`             | 11      | 3      | 8      | 0       | 0       | 0      |
| `oidcc-backchannel-rp-initiated-logout-certification-test-plan` | 2       | 2      | 0      | 0       | 0       | 0      |

0 failed conditions across all four plans (1754 + 36 + 550 + 90 successful conditions).

**Review** means the test passed but wants a screenshot for a certification submission: the
error page for an unregistered `redirect_uri`, the re-authentication page for `prompt=login` and
`max_age=1`, and the logout error/confirmation/signed-out pages. The scripted browser captures them
automatically; nothing needs fixing.

### Warnings (accepted)

- **`oidcc-scope-profile` – `VerifyScopesReturnedInUserInfoClaims`.** `profile` releases what idp
  knows: `name`, `preferred_username`, `nickname`, `picture` (when set) and `updated_at`. There is
  no `given_name`, `family_name`, `birthdate`, `locale` etc. to release.
- **`oidcc-scope-email`, `oidcc-alternate-happy-flow` – `EnsureIdTokenDoesNotContainEmailForScopeEmail`.**
  Deliberate: scope claims (`email`, `name`, `groups`, …) go into the ID token as well as userinfo
  (`conformIdTokenClaims: false`), because many self-hosted apps only read the ID token. The spec
  allows it; the suite flags it as worth a look.

### Skipped (accepted)

- **`oidcc-scope-address`, `oidcc-scope-phone`, `oidcc-scope-all`.** idp has no address or phone
  data, so those scopes aren't offered.
- **`oidcc-unsigned-request-object-supported-correctly-or-rejected-as-unsupported`.** Request
  objects (`request` / `request_uri`) aren't supported; idp answers `request_not_supported`, which
  the Basic profile permits. `oidcc-ensure-request-object-with-redirect-uri` then shows the
  redirect-URI error page (a Review result).

## What the first runs found (fixed)

- **`prompt=none` always failed** with `interaction_required`, because every request is sent through
  our interaction. It's now decided without UI from the idp session (`oidc/silent.ts`): success
  when nothing needs asking, otherwise `login_required`, `consent_required` or
  `interaction_required` back to the app. This also fixed `oidcc-id-token-hint`.
- **`prompt=login` / `max_age` for a password-only person** landed on "set up a passkey": the
  re-authentication step thought `basic` couldn't be reached with a password (`web/flow.ts`).
- **`acr_values=basic mfa strong` demanded `strong`.** `acr_values` lists acceptable alternatives,
  so the least demanding listed level now counts (still never below the client's own level).
- **Claims requested with the `claims` parameter** (e.g. `userinfo.name` without the `profile` scope)
  weren't released.
- **POST to the authorization endpoint** returned 404 (OIDC Core 3.1.2.1 requires it). Enabled
  when the issuer is https; oidc-provider then needs its own session cookie `SameSite=None`. idp's
  session cookie, which actually decides sign-ins, stays `Lax`.
- **RP-initiated logout failed** with "could not find logout details": idp ended its own session
  (destroying oidc-provider's) before oidc-provider handled the confirmation. It now ends it
  afterwards and doesn't send a second logout token to apps oidc-provider already notified.
- **Logout without `id_token_hint`** signed out silently; any site could link to it. It now asks
  ("Sign out of …?"); apps that send `id_token_hint` still skip the question.

## Running it again

```sh
scripts/conformance/run.sh            # all four plans; tears everything down afterwards
KEEP=1 scripts/conformance/run.sh 'oidcc-basic-certification-test-plan[server_metadata=discovery][client_registration=static_client]:oidcc-prompt-login'
python3 scripts/conformance/summary.py <plan-id>   # per-module results (while KEEP=1 leaves the suite up)
scripts/conformance/run.sh down
```

What it does:

1. Clones the suite into `/tmp/idp-conformance` (only for its Python runner) and starts the
   published suite images plus a Caddy container (`tls internal`) that serves
   `https://idp.conf.test` inside the Docker network (`compose.yaml`, everything labelled
   `owner=idp-conformance`).
2. Starts a throwaway idp dev server on `172.17.0.1:5190` with `scripts/conformance/config.d`
   (four clients: `conformance-1`, `conformance-2`, `conformance-post`, and `conformance-bc` with a
   back-channel logout URI, used only by the back-channel plan) and a fresh data dir in
   `/tmp/idp-conf`, seeded with one password user (`seed-user.ts`). File watching is off
   (`vite.config.ts`) so edits elsewhere don't reload it mid-run; restart it after changing code.
3. Fills the client secrets into `suite-config.template.json` (the suite's scripted browser types
   the username and password into `/interaction/…`) and runs the plans with
   `expected-failures.json` / `expected-skips.json`, so the exit status is 0 when only the accepted
   warnings and skips above occur.

Needs Docker, `uv`, the repo's `node_modules`, and free ports `127.0.0.1:8443` (the suite's
hostname `localhost.emobix.co.uk` resolves to 127.0.0.1; the idp sends back-channel logout tokens
there) and `172.17.0.1:5190`. The suite's browser is HtmlUnit, which can't run SvelteKit's module
scripts, so these runs also prove the sign-in pages work as plain HTML forms.
