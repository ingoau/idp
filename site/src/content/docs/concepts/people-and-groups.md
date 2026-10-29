---
title: People, groups & permissions
description: Accounts, usernames, groups, the four permissions, join requests and attributes.
---

Groups and what they allow are declared in config. Who is in them is state in the database, managed in
the portal and admin UI.

## People

- Every person has a random, permanent ID (a UUID). That's the `sub` apps receive, so renaming someone
  never breaks their app accounts. Forward auth sends it as `Remote-User-Id`, LDAP as `entryUUID`.
- **Usernames** are 2–32 characters of lowercase letters, digits, `.`, `_` and `-`, starting with a letter.
  `admin`, `root` and `system` are reserved. Admins can rename anyone (with a warning naming LDAP and
  forward-auth apps that key on the username); people can't rename themselves.
- **Email is optional.** When set, it's unique and either it or the username signs in. Without one,
  anything email-based is hidden for that person and recovery goes through an admin setup link.
- Accounts come from **invite links** (expiry, max uses, target groups, revocable), from admins creating
  people directly, from [importers](/guides/importing/), or from an
  [upstream provider](/guides/upstreams/) with `create_accounts: true`.
- **Setup links** let someone add a passkey or password without knowing their old one. They are shown
  once, expire, and are how admins help people who are locked out.
- Disabling someone ends their sessions immediately and tells apps through back-channel logout.

## Groups

```yaml
groups:
  admins:
    permissions: [admin]
    hidden: true
  organisers:
    description: Runs the club
    permissions:
      - manage_members: [members, organisers]
      - invite: [members]
  members:
    requestable_by: ['*']
    leavable: true
    request_expiry: 14d
```

- **Visibility.** A group is visible to its members and to people who may ask to join it. `hidden: true`
  hides it in the UI even from members; it is still in tokens and LDAP.
- **Join requests.** `requestable_by` lists groups whose members may ask to join (`["*"]` for everyone).
  Managers approve or deny; requests expire after `request_expiry`. Everyone who can approve gets a live
  badge; email goes to the group's managers, or to admins if it has none.
- **Leaving.** `leavable: true` lets members leave on their own. Groups synced from an upstream are never
  leavable.

Apps decide access by group: every client and forward-auth rule has `allowed_groups`.

## Permissions

A person's permissions are the union over all their groups.

| Permission                                  | Grants                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `admin`                                     | Everything, including secrets, sessions, the audit log and config edits                  |
| `manage_members: [groups]`                  | Add and remove existing people in those groups, see their members, approve join requests |
| `invite: [groups]`                          | Create invites, or people directly, into those groups                                    |
| `edit_attributes: { attributes, users_in }` | Edit those attributes for people in those groups                                         |

Validation computes what each group can effectively reach and warns when a group can grant `admin`
indirectly; cycles are rejected; a config with no `admin` group is an error. The last member of an admin
group can't be removed. Resetting someone's MFA, disabling and deleting accounts are admin-only (people
may delete themselves when `accounts.self_delete` is on).

Managers act at `admin.level` (default `mfa`). A manager adding someone to a group whose apps need a
higher level is warned first: "Sam will need to set up a passkey next time they sign in."

## Attributes

Attributes are typed per-person values that apps can receive as claims.

```yaml
attributes:
  pronouns: { type: string, user_editable: true }
  quota_gb: { type: int, default: 50, claim: quota, unit: GB }
  jellyfin_admin: { type: bool }
  shell: { type: enum, values: [bash, zsh, fish] }
```

Types are `string`, `int`, `bool`, `enum` and `list`. Values live in the database; people edit their own
when `user_editable` is set, managers with `edit_attributes`, admins always. A client only receives the
attributes listed in its `attributes:` (`["*"]` for all), under the attribute's `claim` name. Names that
collide with standard claims (`email`, `groups`, `name`, …) are rejected.
