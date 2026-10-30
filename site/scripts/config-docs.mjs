// Human descriptions and defaults for every option in static/schema/v1.json.
// gen-config-reference.mjs walks the schema and looks paths up here; a schema option with no
// entry is reported (and fails `--strict`), so new options can't silently go undocumented.
// Paths: `<id>` for map keys, `[]` for list items. `def` is the default, as Markdown.

/** One section per top-level key, in the order they appear on the page. */
export const sections = {
	version: {
		intro: 'Every file in `config.d` starts with `version: 1`. Older versions are migrated in memory with a warning; `idp config migrate` rewrites the files.'
	},
	server: {
		intro: 'Where idp is reachable and which proxies it trusts. `server.url` is the OIDC issuer and the base of every link idp sends.',
		example: `server:\n  url: https://id.home.example\n  trusted_proxies: [private] # proxy on the same Docker network`
	},
	config: {
		intro: 'How idp treats your config files.',
		example: `config:\n  writable: true   # let the admin UI edit config.d`
	},
	auth: {
		intro: 'Sign-in methods and the security levels apps can ask for. See [Security levels](/concepts/security-levels/) and [Sign-in methods](/concepts/sign-in-methods/).',
		example: `auth:\n  passkeys_only: false\n  password: { min_length: 12, check_breached: true }\n  enrolment: { grace_period: 7d }\n  levels:\n    mfa: { max_age: 7d }\n    strong: { max_age: 15m }`
	},
	admin: {
		intro: 'What admins (and group managers, for their scoped actions) need before they can act.',
		example: `admin:\n  level: mfa\n  sensitive_level: strong\n  sudo_window: 15m`
	},
	sessions: {
		intro: 'How long a portal session lasts. Security levels, not session length, decide when people re-verify. Token lifetimes are fixed: access and ID tokens 10 minutes, refresh tokens 30 days.',
		example: `sessions:\n  idle: 14d\n  absolute: 90d`
	},
	branding: {
		intro: 'Name, colour and look of every page and email. See [Branding & custom CSS](/guides/branding/).',
		example: `branding:\n  name: Wolf Lab\n  hue: 85          # or color: "#f5c542"`
	},
	portal: {
		intro: 'The apps launcher.',
		example: `portal:\n  categories: [Media, Home, Tools]`
	},
	accounts: {
		intro: 'Account policies.',
		example: `accounts:\n  self_delete: false\n  email_editable: true\n  audit_retention: 365d`
	},
	clients: {
		intro: 'Apps that sign in with OpenID Connect (or LDAP, with `type: ldap`). The map key is the client ID; the secret is derived from the master key, so nothing is stored. See [Any OIDC app](/guides/apps/oidc/).',
		example: `clients:\n  immich:\n    url: https://photos.home.example\n    redirect_uris: [https://photos.home.example/auth/login, app.immich:///oauth-callback]\n    allowed_groups: [family]\n    level: basic\n    attributes: [quota_gb]`
	},
	groups: {
		intro: 'Groups and what they allow. Who is in them is state in the database, managed in the UI. See [People, groups & permissions](/concepts/people-and-groups/).',
		example: `groups:\n  admins: { permissions: [admin], hidden: true }\n  organisers:\n    permissions:\n      - manage_members: [members, organisers]\n      - invite: [members]\n      - edit_attributes: { attributes: [jellyfin_admin], users_in: [members] }\n  members:\n    requestable_by: ["*"]\n    leavable: true`
	},
	attributes: {
		intro: 'Extra per-person values (declared here, stored in the database) that apps can receive as claims.',
		example: `attributes:\n  pronouns:       { type: string, user_editable: true }\n  quota_gb:       { type: int, default: 50, claim: quota, unit: GB }\n  jellyfin_admin: { type: bool }`
	},
	upstreams: {
		intro: 'Sign in with GitHub or any OpenID Connect provider. See [Upstream sign-in](/guides/upstreams/).',
		example: `upstreams:\n  github:\n    type: github\n    client_id: Iv1.0123456789abcdef\n    client_secret: { file: /run/secrets/github }\n    allow: { orgs: [hackclub-cbr] }`
	},
	forward_auth: {
		intro: 'Protect apps without OIDC at the reverse proxy. Either a plain list of rules, or an object with `domains` and `rules`. See [Forward auth](/guides/forward-auth/).',
		example: `forward_auth:\n  domains:\n    - { domain: home.example }\n  rules:\n    - host: sonarr.home.example\n      allowed_groups: [admins]\n      level: mfa\n      bypass: [/api/*]`
	},
	ldap: {
		intro: 'A read-only, LLDAP-compatible directory for apps that only speak LDAP. Off by default. See [LDAP](/guides/ldap/).',
		example: `ldap:\n  enabled: true\n  base_dn: dc=home,dc=example\n  listeners:\n    plain: { port: 3890 }`
	},
	smtp: {
		intro: 'Outgoing email. Optional: without it, every flow works with links shown in the UI. See [Email](/guides/email/).',
		example: `smtp:\n  host: smtp.example.com\n  port: 587\n  username: idp@home.example\n  password: { file: /run/secrets/smtp }\n  from: idp@home.example`
	},
	webhooks: {
		intro: 'HTTP callbacks for events, HMAC-signed and retried. See [Webhooks](/guides/webhooks/).',
		example: `webhooks:\n  alerts:\n    url: https://ntfy.home.example/idp\n    events: [user.created, group.join_requested, factor.added]`
	},
	ops: {
		intro: 'Operational switches.',
		example: `ops:\n  update_check: false\n  icon_fetch: true\n  metrics: true`
	}
};

const levelDef = (d) => `\`${d}\``;

export const options = {
	$schema: { d: 'Optional. Lets editors that read `$schema` keys find the JSON Schema; the `# yaml-language-server:` comment does the same for VS Code.' },
	version: { d: 'Config format version. Must be `1`.' },

	'server.url': { d: 'Public HTTPS address of idp, without a trailing slash. Used as the OIDC issuer, the passkey origin and in every link. `localhost` is allowed for development.', def: 'none (required outside development)' },
	'server.next_url': { d: 'During a [domain move](/guides/domain-migration/): the new address. It is live, but `url` is still the issuer, and people are asked to add a passkey for the new host.' },
	'server.previous_urls': { d: 'After a domain move: old addresses that only serve passkey handoffs and redirects.' },
	'server.listen': { d: 'Reserved. The listen address comes from the `HOST` and `PORT` [environment variables](/reference/environment/).' },
	'server.trusted_proxies': { d: 'Proxies whose forwarding headers (`X-Forwarded-*`, `Forwarded`, `client_ip_header`) are trusted: IPs, CIDRs, or the shorthands `loopback` (`127.0.0.0/8`, `::1`) and `private` (loopback plus `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`). Sign-in works without it, but every request then shows the proxy\'s IP and forward auth can\'t work. The client IP is the right-most forwarded address that is not a trusted proxy. See [Client IPs](/guides/forward-auth/#client-ips).', def: 'none (`[]`)' },
	'server.client_ip_header': { d: 'Take the client IP from this header instead, e.g. `CF-Connecting-IP` behind Cloudflare Tunnel.' },

	'config.writable': { d: 'Let the admin UI edit config. Changes go into the file and place where an item is defined, keeping comments; new items go into `config.d/ui.yaml`. Edits are a sensitive action.', def: '`false`' },

	'auth.passkeys_only': { d: 'Only passkeys (and upstream providers) can sign in; the password / email-code screen never appears.', def: '`false`' },
	'auth.rp_id': { d: 'WebAuthn relying-party ID. Changing it breaks every existing passkey.', def: 'host of `server.url`' },
	'auth.inline_enrolment': { d: 'Let a password-only user add their first second factor during sign-in. When `false`, they need a setup link from an admin or manager.', def: '`true`' },
	'auth.password.min_length': { d: 'Minimum password length (at least 8).', def: '`12`' },
	'auth.password.max_length': { d: 'Maximum password length (at most 1024).', def: '`128`' },
	'auth.password.check_breached': { d: 'Reject passwords found in Have I Been Pwned, using its k-anonymity API (only a hash prefix leaves the server).', def: '`false`' },
	'auth.recovery_codes': { d: 'How many recovery codes a person gets (4–20).', def: '`10`' },
	'auth.email_otp.login': { d: 'Allow signing in with a code sent by email (needs SMTP and a verified address).', def: '`true`' },
	'auth.email_otp.as_second_factor': { d: 'Count an email code as a second factor towards `mfa`. Only takes effect when `email_reset` is off.', def: '`false`' },
	'auth.email_reset': { d: 'Allow "forgot password" by email. A reset never removes a second factor.', def: '`true`' },
	'auth.enrolment.grace_period': { d: 'How long people may skip setting up a factor their apps require. `0` makes it required immediately.', def: '`7d`' },
	'auth.default_level': { d: 'Level for clients and forward-auth rules that don\'t set one.', def: levelDef('basic') },
	'auth.levels.mfa.max_age': { d: 'How long the factors behind an `mfa` session stay fresh.', def: '`7d`' },
	'auth.levels.strong.max_age': { d: 'How long the factors behind a `strong` session stay fresh.', def: '`15m`' },

	'admin.level': { d: 'Level needed to open the admin UI and make routine changes (invites, memberships, setup links). Also used by group managers. `basic` gets a warning.', def: levelDef('mfa') },
	'admin.sensitive_level': { d: 'Level needed for sensitive actions: revealing secrets, editing config, changing admins, resetting MFA, disabling or deleting people, rotating keys. `basic` is refused.', def: levelDef('strong') },
	'admin.sudo_window': { d: 'After a fresh check, sensitive actions stay unlocked this long. Also how recent a sign-in must be to change your own sign-in methods.', def: '`15m`' },

	'sessions.idle': { d: 'A session ends after this long without use.', def: '`14d`' },
	'sessions.absolute': { d: 'A session ends this long after sign-in, however active.', def: '`90d`' },

	'branding.name': { d: 'Name shown in the sidebar, sign-in pages and emails (max 80 characters).', def: '`idp`' },
	'branding.logo': { d: 'Logo image URL.' },
	'branding.hue': { d: 'Brand hue, 0–360. A palette is generated from it in OKLCH, with contrast checked for light and dark mode.', def: '`85` (warm yellow)' },
	'branding.color': { d: 'A hex colour instead of `hue`; its hue is extracted.' },
	'branding.radius': { d: 'Corner radius token (CSS length), e.g. `10px`.', def: '`14px`' },
	'branding.spacing': { d: 'Spacing scale token (CSS value).' },
	'branding.font': { d: 'Font family to use instead of Lexend. Must be available without external requests.' },
	'branding.css': { d: 'Custom CSS, applied after the built-in styles. Target stable class names and `--idp-*` variables. The strict CSP blocks external `url()` and `@import`.' },

	'portal.categories': { d: 'Order of app categories in the launcher. Apps pick one with `category`; apps without one go into a trailing "Other".' },

	'accounts.self_delete': { d: 'Let people delete their own account from Profile, after a `strong` check.', def: '`false`' },
	'accounts.email_editable': { d: 'Let people change their own email address (the new one is verified).', def: '`true`' },
	'accounts.audit_retention': { d: 'How long audit log entries are kept.', def: '`365d`' },

	'clients.<id>': { d: 'The key is the client ID: lowercase letters, digits, `-` and `_`, up to 64 characters.' },
	'clients.<id>.type': { d: '`oidc` for OpenID Connect, `ldap` for an LDAP client with a service account.', def: '`oidc`' },
	'clients.<id>.name': { d: 'Display name in the launcher, consent screen and admin.', def: 'key in title case' },
	'clients.<id>.description': { d: 'Short description shown to people.' },
	'clients.<id>.client_id': { d: 'Use a different client ID than the key, e.g. to keep the ID from a previous identity provider.', def: 'the key' },
	'clients.<id>.previous_ids': { d: 'Old client IDs that keep working during a change.' },
	'clients.<id>.renamed_from': { d: 'Old keys this client was renamed from, oldest first. Consents move over, the old keys keep working as client IDs (unless `client_id` is set) and the secret stays the same; `idp plan` shows a rename instead of a delete and an add.' },
	'clients.<id>.url': { d: 'The app\'s address. Used for the launcher, logout redirects and the "Allow this address" fix for redirect mismatches.' },
	'clients.<id>.redirect_uris': { d: 'Exact redirect URIs the app may use. `javascript:` and `data:` are rejected.' },
	'clients.<id>.post_logout_redirect_uris': { d: 'Where the app may send people after logout.', def: '`[url]`' },
	'clients.<id>.backchannel_logout_uri': { d: 'Back-channel logout endpoint of the app. idp calls it on sign-out, when someone is disabled or deleted, loses access, or a session is revoked.' },
	'clients.<id>.public': { d: 'A public client (single-page or mobile app) with no secret; PKCE (S256) is required.', def: '`true` when `token_auth_method: none`' },
	'clients.<id>.secret': { d: 'Use an external secret instead of the derived one: `{ file: … }`, `{ env: … }` or `{ hash: … }`. The UI then shows "managed externally".' },
	'clients.<id>.secret_prefix': { d: 'Prefix the derived secret with `idp_` (helps secret scanners).', def: '`false`' },
	'clients.<id>.token_auth_method': { d: 'How the app authenticates at the token endpoint.', def: '`client_secret_basic`' },
	'clients.<id>.scopes': { d: 'Scopes the app may request.', def: '`[openid, profile, email, groups]`' },
	'clients.<id>.claims': { d: 'Extra claims to include.' },
	'clients.<id>.groups_claim': { d: '`relevant` sends only the groups listed in `allowed_groups`; `all` sends every group the person is in.', def: '`relevant` (all groups when `allowed_groups: ["*"]`)' },
	'clients.<id>.allowed_groups': { d: '**Required.** Groups whose members may use the app. `["*"]` means anyone with an account. Leaving it out is an error, so an app can\'t be exposed by accident.' },
	'clients.<id>.level': { d: 'Security level the app needs. Apps can ask for more with `acr_values`, never less.', def: '`auth.default_level`' },
	'clients.<id>.max_age': { d: 'How recent the sign-in must be for this app; older sessions are asked to verify again.' },
	'clients.<id>.consent': { d: 'Show a consent screen the first time someone opens the app (and when the requested scopes change).', def: '`true`' },
	'clients.<id>.attributes': { d: 'Attributes released to the app as claims. `["*"]` releases all; `idp plan` flags newly released ones.', def: 'none' },
	'clients.<id>.app_passwords': { d: 'Allow people to create app passwords for this client.', def: '`true` for `type: ldap`, else `false`' },
	'clients.<id>.allow_app_passwords_above_basic': { d: 'Accept app passwords even though the client\'s level is above `basic`.', def: '`false`' },
	'clients.<id>.icon': { d: 'Launcher icon: a [selfh.st icons](https://selfh.st/icons/) reference name such as `home-assistant`.', def: 'the key' },
	'clients.<id>.icon_url': { d: 'Any image URL as the icon instead (fetched and cached by the server).' },
	'clients.<id>.category': { d: 'Launcher category, one of `portal.categories`.' },
	'clients.<id>.launch_url': { d: 'Where the launcher tile goes.', def: '`url`' },
	'clients.<id>.hidden': { d: 'Hide the app from the launcher (it still works).', def: '`false`' },
	'clients.<id>.service_account': { d: 'For `type: ldap`: the app\'s LDAP service account. Its bind DN is `uid=<id>,ou=service,<base_dn>` and its password is derived (shown in the admin UI).' },
	'clients.<id>.service_account.can_see.groups': { d: 'Groups (and their members) the service account can see. `["*"]` for all. Once `service_account` is set, leaving this out means it sees no groups; without `service_account`, LDAP lookups use the client\'s `allowed_groups`.', def: 'none (`[]`)' },
	'clients.<id>.service_account.can_see.attributes': { d: 'Attributes the service account can read. Once `service_account` is set, leaving this out means none; without `service_account`, the client\'s `attributes`.', def: 'none (`[]`)' },

	'groups.<id>': { d: 'The key is the group name: lowercase letters, digits, `-` and `_`, up to 64 characters.' },
	'groups.<id>.description': { d: 'Shown to members and to people who can ask to join.' },
	'groups.<id>.permissions': { d: 'What members may do: `admin`, `{ manage_members: [groups] }`, `{ invite: [groups] }`, `{ edit_attributes: { attributes: […], users_in: [groups] } }`. Permissions are the union over all of a person\'s groups. See [permissions](/concepts/people-and-groups/#permissions).' },
	'groups.<id>.requestable_by': { d: 'Who may ask to join: groups, or `["*"]` for everyone with an account. Managers approve.' },
	'groups.<id>.request_expiry': { d: 'Join requests expire after this long.', def: '`14d`' },
	'groups.<id>.leavable': { d: 'Members may leave on their own. Synced groups are never leavable.', def: '`false`' },
	'groups.<id>.hidden': { d: 'Hide the group in the UI, even from members (still in claims and LDAP). Can\'t be combined with `requestable_by`.', def: '`false`' },
	'groups.<id>.renamed_from': { d: 'Old keys this group was renamed from; memberships and requests move over.' },

	'attributes.<id>': { d: 'The key is the attribute name. Names that collide with standard claims (`email`, `groups`, `name`, …) are rejected.' },
	'attributes.<id>.type': { d: 'Value type. **Required.**' },
	'attributes.<id>.label': { d: 'Label shown in the UI.' },
	'attributes.<id>.values': { d: 'Allowed values for `type: enum`.' },
	'attributes.<id>.default': { d: 'Value for people who have none set.' },
	'attributes.<id>.user_editable': { d: 'People can edit their own value in Profile.', def: '`false`' },
	'attributes.<id>.claim': { d: 'Claim name apps receive it as.', def: 'the key' },
	'attributes.<id>.unit': { d: 'Unit shown next to the value (e.g. `GB`).' },

	'upstreams.<id>': { d: 'The key names the provider; its callback URL is `<server.url>/upstream/<id>/callback`.' },
	'upstreams.<id>.type': { d: '`github`, or `oidc` for any OpenID Connect provider. **Required.**' },
	'upstreams.<id>.name': { d: 'Button label.', def: '`GitHub`, or the key in title case' },
	'upstreams.<id>.icon': { d: 'Icon reference name for the button.' },
	'upstreams.<id>.issuer': { d: 'For `type: oidc`: the provider\'s issuer URL (discovery is used).' },
	'upstreams.<id>.client_id': { d: 'Client ID registered at the provider.' },
	'upstreams.<id>.client_secret': { d: 'Client secret: a string, `{ file: … }` or `{ env: … }`.' },
	'upstreams.<id>.scopes': { d: 'Scopes to request.', def: 'GitHub: `read:user user:email` (+ `read:org` when orgs or teams are used); OIDC: `openid profile email`' },
	'upstreams.<id>.allow.email_domains': { d: 'Allow verified emails in these domains.' },
	'upstreams.<id>.allow.emails': { d: 'Allow these verified email addresses.' },
	'upstreams.<id>.allow.orgs': { d: 'GitHub: allow members of these organisations.' },
	'upstreams.<id>.allow.teams': { d: 'GitHub: allow members of these teams (`org/team`).' },
	'upstreams.<id>.allow.any': { d: 'Allow any identity from this provider.' },
	'upstreams.<id>.create_accounts': { d: 'Create an account on first sign-in when an allow rule matches (needs an explicit `allow`). Otherwise upstream sign-in only works for existing, linked accounts or a matching verified email.', def: '`false`' },
	'upstreams.<id>.default_groups': { d: 'Groups new accounts from this provider join.' },
	'upstreams.<id>.trust_level': { d: 'What an upstream sign-in counts as.', def: levelDef('basic') },
	'upstreams.<id>.claims.username': { d: 'Upstream claim used as the username.', def: '`preferred_username` (GitHub: login)' },
	'upstreams.<id>.claims.email': { d: 'Upstream claim used as the email.', def: '`email`' },
	'upstreams.<id>.claims.name': { d: 'Upstream claim used as the display name.', def: '`name`' },
	'upstreams.<id>.claims.groups': { d: 'Upstream claim with group values for `claim_value` mappings.', def: '`groups`' },
	'upstreams.<id>.group_sync.resync_after': { d: 'Re-check upstream memberships this long after sign-in, silently where the provider allows. Off when unset.' },
	'upstreams.<id>.group_sync.map[]': { d: 'Mappings onto local groups: `{ team: org/team, group: … }`, `{ org: …, group: … }` or `{ claim_value: …, group: … }`. Synced memberships are read-only in the UI and removed when upstream removes them.' },
	'upstreams.<id>.group_sync.map[].team': { d: 'GitHub team as `org/team`.' },
	'upstreams.<id>.group_sync.map[].org': { d: 'GitHub organisation.' },
	'upstreams.<id>.group_sync.map[].claim_value': { d: 'A value in the upstream groups claim.' },
	'upstreams.<id>.group_sync.map[].group': { d: 'Local group to add the person to.' },

	'forward_auth.domains[]': { d: 'Parent domains that receive the forward-auth cookie. Apps must sit under one of them.', def: 'the parent domain of `server.url`' },
	'forward_auth.domains[].domain': { d: 'Cookie domain, e.g. `home.example`.' },
	'forward_auth.domains[].host': { d: 'Hostname idp answers on under that domain (needed for domains other than idp\'s own).', def: 'host of `server.url`' },
	'forward_auth.rules[]': { d: 'One rule per protected host. With the list form, `forward_auth:` is this list.' },
	'forward_auth.rules[].host': { d: 'Host this rule protects, e.g. `sonarr.home.example`. **Required.**' },
	'forward_auth.rules[].name': { d: 'Display name.', def: 'first label of the host, title case' },
	'forward_auth.rules[].icon': { d: 'Launcher icon reference name.', def: 'first label of the host' },
	'forward_auth.rules[].icon_url': { d: 'Icon image URL instead.' },
	'forward_auth.rules[].category': { d: 'Launcher category.' },
	'forward_auth.rules[].description': { d: 'Short description shown to people.' },
	'forward_auth.rules[].allowed_groups': { d: '**Required.** Who may open the host; `["*"]` for anyone with an account.' },
	'forward_auth.rules[].level': { d: 'Security level needed.', def: '`auth.default_level`' },
	'forward_auth.rules[].max_age': { d: 'How recent the sign-in must be.' },
	'forward_auth.rules[].paths[]': { d: 'Per-path overrides; the longest matching `path` wins.' },
	'forward_auth.rules[].paths[].path': { d: 'Path pattern, e.g. `/admin/*`.' },
	'forward_auth.rules[].paths[].allowed_groups': { d: 'Groups for this path.' },
	'forward_auth.rules[].paths[].level': { d: 'Level for this path.' },
	'forward_auth.rules[].bypass': { d: 'Path patterns that skip authentication (health checks, APIs with their own tokens).' },
	'forward_auth.rules[].basic_auth': { d: 'Accept HTTP basic auth with an app password (for WebDAV-style clients). Only for `basic` rules.', def: '`false`' },
	'forward_auth.rules[].client': { d: 'Client whose app passwords `basic_auth` accepts.', def: 'app passwords made for this host' },
	'forward_auth.rules[].user_header': { d: 'What goes in `Remote-User`: the `username` or the person\'s `uuid` (rename-proof). `Remote-User-Id` always carries the UUID.', def: '`username`' },
	'forward_auth.rules[].hidden': { d: 'Hide from the launcher.', def: '`false`' },

	'ldap.enabled': { d: 'Run the LDAP server.', def: '`false`' },
	'ldap.base_dn': { d: 'Base DN of the directory.', def: 'from the host of `server.url` (`id.home.example` → `dc=id,dc=home,dc=example`)' },
	'ldap.dn_attribute': { d: '`uid` (username) or `entryUUID` for rename-proof DNs.', def: '`uid`' },
	'ldap.listeners.plain.port': { d: 'Port for plain LDAP (keep it on an internal network).' },
	'ldap.listeners.plain.host': { d: 'Address to bind.', def: '`0.0.0.0`' },
	'ldap.listeners.ldaps.port': { d: 'Port for LDAPS.' },
	'ldap.listeners.ldaps.host': { d: 'Address to bind.', def: '`0.0.0.0`' },
	'ldap.listeners.ldaps.cert': { d: 'Path to the PEM certificate. **Required** for LDAPS.' },
	'ldap.listeners.ldaps.key': { d: 'Path to the PEM private key. **Required** for LDAPS.' },

	'smtp.host': { d: 'SMTP server. **Required.**' },
	'smtp.port': { d: 'SMTP port.', def: '`587`' },
	'smtp.secure': { d: 'Use implicit TLS. Otherwise STARTTLS is used when the server offers it.', def: '`true` when `port` is 465' },
	'smtp.username': { d: 'SMTP user.', def: '`from` (when a password is set)' },
	'smtp.password': { d: 'SMTP password: a string, `{ file: … }` or `{ env: … }`.' },
	'smtp.from': { d: 'Sender address. **Required.**' },

	'webhooks.<id>': { d: 'The key names the webhook; its default signing secret is derived from it.' },
	'webhooks.<id>.url': { d: 'Where to POST events. **Required.**' },
	'webhooks.<id>.events': { d: 'Events to send; empty or `["*"]` for all.', def: 'all' },
	'webhooks.<id>.secret': { d: 'Signing secret instead of the derived one: `{ file: … }`, `{ env: … }`.' },

	'ops.update_check': { d: 'Check GitHub releases for a newer version (nothing identifying is sent).', def: '`true`' },
	'ops.icon_fetch': { d: 'Fetch app icons from selfh.st on the server and cache them in `/data`. Browsers never contact the CDN.', def: '`true`' },
	'ops.metrics': { d: 'Serve Prometheus metrics at `/metrics`.', def: '`true`' }
};
