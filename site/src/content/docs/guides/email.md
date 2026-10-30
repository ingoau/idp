---
title: Email
description: SMTP settings, what idp sends, and customising the templates.
---

Email is optional. Without it, every flow still works with links shown in the UI: invites and setup links
are copied and sent however you like. With SMTP configured, idp also sends sign-in codes, address
confirmations, invites, setup links, password resets, join-request notices, new-factor alerts and domain
migration reminders.

```yaml title="config.d/smtp.yaml"
smtp:
  host: smtp.example.com
  port: 587                     # default; STARTTLS when offered
  username: idp@home.example
  password: { file: /run/secrets/smtp }
  from: idp@home.example
```

Use `secure: true` (or port 465) for implicit TLS. The wizard's checks and the admin overview tell you
whether SMTP works.

**Codes** are 6 digits, valid for 10 minutes, single use, with five attempts, rate limited per account and
IP. Email codes sign people in at `basic` and only count as a second factor if you set
`auth.email_otp.as_second_factor` and turn off `auth.email_reset`.

## Delivery and retries

idp never makes anyone wait for the mail server. Each email is rendered when it's asked for and put in a
queue in the database (`email_outbox`); a background sender delivers it within a second or two. If the
mail server is down or slow, it tries again after 30 seconds, then 1, 2, 4… minutes (at most an hour
apart) for up to 24 hours, and survives restarts. Then the email is marked **failed**.

Codes and links aren't worth sending once they've expired: a sign-in code still unsent after 10 minutes,
a reset link after 30 minutes, or a setup link past its expiry is marked **expired** and dropped.

When the mail server itself fails (timeout, connection refused, wrong password), idp pauses the whole
queue and backs off instead of burning every email's attempts; the email closest to expiring goes first
when it resumes. A rotated `smtp.password` file is picked up without a restart.

The CLI only queues mail (and webhooks); the running server sends them. Mail queued while the server is
stopped goes out when it starts.

**Admin → Activity → Emails** lists recent mail with its status, attempts and the mail server's last
error, and has **Retry** for failed notices. When mail is failing, the Overview's System card says so
("3 emails couldn't be sent") with the last error.

Privacy: emails that carry a code or a link are never shown there (not even the subject, which holds the
code). While they wait in the queue their subject and text are encrypted with a key derived from
`master.key`, so a copy of the database alone doesn't reveal them, and both are deleted as soon as the
email is sent, expires or fails, so they can't be retried; send a new code or link instead. Finished rows are pruned after 30 days. If SMTP isn't
configured, nothing is queued.

Prometheus (`ops.metrics`): `idp_email_queued_total`, `idp_email_sent_total`,
`idp_email_send_errors_total`, `idp_email_dropped_total{status="failed|expired"}` and the
`idp_email_outbox{status}` gauge.

## Templates

Emails are plain text with a branded HTML version (links become a button). To change the wording, put
files in the templates directory: `templates/` next to `config.d` (so `/config/templates` in the
container), or wherever `IDP_TEMPLATES_DIR` points. Each file is `<name>.txt`; the first line is the
subject:

```text title="/config/templates/invite.txt"
Subject: Welcome to {{name}}, {{user}}
Hi {{user}},

{{inviter}} added you to {{name}}. Open this link to make a passkey (it works once, until {{expires}}):

{{link}}
```

| Template | Sent when | Placeholders |
| --- | --- | --- |
| `login-code` | Someone signs in with an email code | `name`, `user`, `code` |
| `verify-email` | Someone confirms a new address | `name`, `user`, `code` |
| `invite` | An invite is emailed | `name`, `user`, `inviter`, `link`, `expires` |
| `setup-link` | A setup link is emailed | `name`, `user`, `link`, `expires` |
| `reset` | "Forgot password" | `name`, `user`, `link` |
| `join-request` | Someone asks to join a group (to its managers) | `name`, `user`, `requester`, `group`, `link` |
| `factor-added` | A sign-in method was added to an account | `name`, `user`, `factor`, `detail`, `link` |
| `help-request` | Someone can't set up a passkey after the grace period | `name`, `user`, `requester`, `link` |
| `migration-reminder` | During a domain move | `name`, `user`, `newHost`, `link` |

`name` is `branding.name`. A paragraph that is only a URL becomes a button in the HTML version. Missing
files fall back to the built-in text.
