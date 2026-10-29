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
  port: 587 # default; STARTTLS when offered
  username: idp@home.example
  password: { file: /run/secrets/smtp }
  from: idp@home.example
```

Use `secure: true` (or port 465) for implicit TLS. The wizard's checks and the admin overview tell you
whether SMTP works.

**Codes** are 6 digits, valid for 10 minutes, single use, with five attempts, rate limited per account and
IP. Email codes sign people in at `basic` and only count as a second factor if you set
`auth.email_otp.as_second_factor` and turn off `auth.email_reset`.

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

| Template             | Sent when                                             | Placeholders                                 |
| -------------------- | ----------------------------------------------------- | -------------------------------------------- |
| `login-code`         | Someone signs in with an email code                   | `name`, `user`, `code`                       |
| `verify-email`       | Someone confirms a new address                        | `name`, `user`, `code`                       |
| `invite`             | An invite is emailed                                  | `name`, `user`, `inviter`, `link`, `expires` |
| `setup-link`         | A setup link is emailed                               | `name`, `user`, `link`, `expires`            |
| `reset`              | "Forgot password"                                     | `name`, `user`, `link`                       |
| `join-request`       | Someone asks to join a group (to its managers)        | `name`, `user`, `requester`, `group`, `link` |
| `factor-added`       | A sign-in method was added to an account              | `name`, `user`, `factor`, `detail`, `link`   |
| `help-request`       | Someone can't set up a passkey after the grace period | `name`, `user`, `requester`, `link`          |
| `migration-reminder` | During a domain move                                  | `name`, `user`, `newHost`, `link`            |

`name` is `branding.name`. A paragraph that is only a URL becomes a button in the HTML version. Missing
files fall back to the built-in text.
