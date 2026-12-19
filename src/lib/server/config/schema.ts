// The v1 config schema. Every file in config.d is validated against `fileSchema`;
// the merged result is validated against `configSchema`. The JSON Schema published
// for editors is generated from `fileSchema` (see jsonschema.ts).
import { z } from 'zod';

export const LEVELS = ['basic', 'mfa', 'strong'] as const;
export type Level = (typeof LEVELS)[number];
export const levelSchema = z.enum(LEVELS, {
	error: (iss) => `"${String(iss.input)}" isn't a level`
});

const key = z
	.string()
	.regex(/^[a-z0-9_-]{1,64}$/, 'use lowercase letters, digits, - and _ (max 64)');

/** "15m", "7d", "12h", "30s" or a number of seconds. */
export const durationSchema = z.union([
	z.number().int().nonnegative(),
	z.string().regex(/^\d+\s*(s|m|h|d|w)$/, 'use a duration like 15m, 12h or 7d')
]);

export function durationMs(
	d: z.infer<typeof durationSchema> | undefined,
	fallback: number
): number {
	if (d === undefined) return fallback;
	if (typeof d === 'number') return d * 1000;
	const m = /^(\d+)\s*(s|m|h|d|w)$/.exec(d)!;
	const n = Number(m[1]);
	const unit = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 }[m[2] as 's'];
	return n * unit;
}

const secretRef = z.union([
	z.object({ file: z.string() }).strict(),
	z.object({ env: z.string() }).strict(),
	z.object({ hash: z.string() }).strict()
]);
const valueRef = z.union([
	z.string(),
	z.object({ file: z.string() }).strict(),
	z.object({ env: z.string() }).strict()
]);

const groupList = z.array(z.string());

const serverSchema = z
	.object({
		url: z.url().optional(),
		next_url: z.url().optional(),
		previous_urls: z.array(z.url()).optional(),
		listen: z.string().optional(),
		trusted_proxies: z.array(z.string()).optional(),
		client_ip_header: z.string().optional()
	})
	.strict();

const levelPolicy = z.object({ max_age: durationSchema.optional() }).strict();

const authSchema = z
	.object({
		passkeys_only: z.boolean().optional(),
		rp_id: z.string().optional(),
		inline_enrolment: z.boolean().optional(),
		password: z
			.object({
				min_length: z.number().int().min(8).optional(),
				max_length: z.number().int().max(1024).optional(),
				check_breached: z.boolean().optional()
			})
			.strict()
			.optional(),
		recovery_codes: z.number().int().min(4).max(20).optional(),
		email_otp: z
			.object({ login: z.boolean().optional(), as_second_factor: z.boolean().optional() })
			.strict()
			.optional(),
		email_reset: z.boolean().optional(),
		enrolment: z.object({ grace_period: durationSchema.optional() }).strict().optional(),
		default_level: levelSchema.optional(),
		levels: z
			.object({ mfa: levelPolicy.optional(), strong: levelPolicy.optional() })
			.strict()
			.optional()
	})
	.strict();

const adminSchema = z
	.object({
		level: levelSchema.optional(),
		sensitive_level: levelSchema.optional(),
		sudo_window: durationSchema.optional()
	})
	.strict();

const sessionsSchema = z
	.object({ idle: durationSchema.optional(), absolute: durationSchema.optional() })
	.strict();

const brandingSchema = z
	.object({
		name: z.string().max(80).optional(),
		logo: z.string().optional(),
		hue: z.number().min(0).max(360).optional(),
		color: z
			.string()
			.regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i, 'use a hex colour like #f5c542')
			.optional(),
		radius: z.string().optional(),
		spacing: z.string().optional(),
		font: z.string().optional(),
		css: z.string().optional()
	})
	.strict();

const portalSchema = z.object({ categories: z.array(z.string()).optional() }).strict();

const accountsSchema = z
	.object({
		self_delete: z.boolean().optional(),
		email_editable: z.boolean().optional(),
		audit_retention: durationSchema.optional()
	})
	.strict();

const forwardAuthRule = z
	.object({
		host: z.string(),
		name: z.string().optional(),
		icon: z.string().optional(),
		icon_url: z.string().optional(),
		category: z.string().optional(),
		description: z.string().optional(),
		allowed_groups: groupList,
		level: levelSchema.optional(),
		max_age: durationSchema.optional(),
		paths: z
			.array(
				z
					.object({
						path: z.string(),
						allowed_groups: groupList.optional(),
						level: levelSchema.optional()
					})
					.strict()
			)
			.optional(),
		bypass: z.array(z.string()).optional(),
		basic_auth: z.boolean().optional(),
		client: z.string().optional(),
		user_header: z.enum(['username', 'uuid']).optional(),
		hidden: z.boolean().optional()
	})
	.strict();

const forwardAuthDomain = z.object({ domain: z.string(), host: z.string().optional() }).strict();

/** `forward_auth:` is a list of rules, or an object with `domains` and `rules`. */
const forwardAuthSchema = z.union([
	z.array(forwardAuthRule),
	z
		.object({
			domains: z.array(forwardAuthDomain).optional(),
			rules: z.array(forwardAuthRule).optional()
		})
		.strict()
]);

const clientSchema = z
	.object({
		type: z.enum(['oidc', 'ldap']).optional(),
		name: z.string().optional(),
		description: z.string().optional(),
		client_id: z.string().optional(),
		previous_ids: z.array(z.string()).optional(),
		renamed_from: z.array(z.string()).optional(),
		url: z.url().optional(),
		redirect_uris: z.array(z.string()).optional(),
		post_logout_redirect_uris: z.array(z.string()).optional(),
		backchannel_logout_uri: z.url().optional(),
		public: z.boolean().optional(),
		secret: secretRef.optional(),
		secret_prefix: z.boolean().optional(),
		token_auth_method: z.enum(['client_secret_basic', 'client_secret_post', 'none']).optional(),
		scopes: z.array(z.string()).optional(),
		claims: z.array(z.string()).optional(),
		groups_claim: z.enum(['all', 'relevant']).optional(),
		allowed_groups: groupList,
		level: levelSchema.optional(),
		max_age: durationSchema.optional(),
		consent: z.boolean().optional(),
		attributes: z.array(z.string()).optional(),
		app_passwords: z.boolean().optional(),
		allow_app_passwords_above_basic: z.boolean().optional(),
		icon: z.string().optional(),
		icon_url: z.string().optional(),
		category: z.string().optional(),
		launch_url: z.string().optional(),
		hidden: z.boolean().optional(),
		service_account: z
			.object({
				can_see: z
					.object({
						groups: groupList.optional(),
						attributes: z.array(z.string()).optional()
					})
					.strict()
					.optional()
			})
			.strict()
			.optional()
	})
	.strict();

/** A portal tile that only links somewhere: no sign-in, no forward auth. */
const bookmarkSchema = z
	.object({
		name: z.string().optional(),
		url: z.url({ protocol: /^https?$/, error: 'use an http:// or https:// URL' }),
		description: z.string().optional(),
		icon: z.string().optional(),
		icon_url: z.string().optional(),
		category: z.string().optional(),
		allowed_groups: groupList.optional(),
		hidden: z.boolean().optional()
	})
	.strict();

const permissionSchema = z.union([
	z.literal('admin'),
	z.object({ manage_members: groupList }).strict(),
	z.object({ invite: groupList }).strict(),
	z
		.object({
			edit_attributes: z.object({ attributes: z.array(z.string()), users_in: groupList }).strict()
		})
		.strict()
]);

const groupSchema = z
	.object({
		description: z.string().optional(),
		permissions: z.array(permissionSchema).optional(),
		requestable_by: groupList.optional(),
		request_expiry: durationSchema.optional(),
		leavable: z.boolean().optional(),
		hidden: z.boolean().optional(),
		renamed_from: z.array(z.string()).optional()
	})
	.strict();

const attributeSchema = z
	.object({
		type: z.enum(['string', 'int', 'bool', 'enum', 'list']),
		label: z.string().optional(),
		values: z.array(z.string()).optional(),
		default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
		user_editable: z.boolean().optional(),
		claim: z.string().optional(),
		unit: z.string().optional()
	})
	.strict();

const groupSyncMap = z.union([
	z.object({ team: z.string(), group: z.string() }).strict(),
	z.object({ org: z.string(), group: z.string() }).strict(),
	z.object({ claim_value: z.string(), group: z.string() }).strict()
]);

const upstreamSchema = z
	.object({
		type: z.enum(['github', 'oidc']),
		name: z.string().optional(),
		icon: z.string().optional(),
		issuer: z.url().optional(),
		client_id: z.string().optional(),
		client_secret: valueRef.optional(),
		scopes: z.array(z.string()).optional(),
		allow: z
			.object({
				email_domains: z.array(z.string()).optional(),
				emails: z.array(z.string()).optional(),
				orgs: z.array(z.string()).optional(),
				teams: z.array(z.string()).optional(),
				any: z.boolean().optional()
			})
			.strict()
			.optional(),
		create_accounts: z.boolean().optional(),
		default_groups: groupList.optional(),
		trust_level: levelSchema.optional(),
		claims: z
			.object({
				username: z.string().optional(),
				email: z.string().optional(),
				name: z.string().optional(),
				groups: z.string().optional()
			})
			.strict()
			.optional(),
		group_sync: z
			.object({ resync_after: durationSchema.optional(), map: z.array(groupSyncMap).optional() })
			.strict()
			.optional()
	})
	.strict();

const ldapSchema = z
	.object({
		enabled: z.boolean().optional(),
		base_dn: z.string().optional(),
		dn_attribute: z.enum(['uid', 'entryUUID']).optional(),
		listeners: z
			.object({
				plain: z
					.object({ port: z.number().int(), host: z.string().optional() })
					.strict()
					.optional(),
				ldaps: z
					.object({
						port: z.number().int(),
						host: z.string().optional(),
						cert: z.string(),
						key: z.string()
					})
					.strict()
					.optional()
			})
			.strict()
			.optional()
	})
	.strict();

const smtpSchema = z
	.object({
		host: z.string(),
		port: z.number().int().optional(),
		secure: z.boolean().optional(),
		username: z.string().optional(),
		password: valueRef.optional(),
		from: z.string()
	})
	.strict();

const webhookSchema = z
	.object({
		url: z.url(),
		events: z.array(z.string()).optional(),
		secret: secretRef.optional()
	})
	.strict();

const opsSchema = z
	.object({
		update_check: z.boolean().optional(),
		icon_fetch: z.boolean().optional(),
		metrics: z.boolean().optional()
	})
	.strict();

/** One file in config.d. Every key is optional; files are merged. */
export const fileSchema = z
	.object({
		$schema: z.string().optional(),
		version: z.literal(1, { error: 'every file starts with `version: 1`' }),
		server: serverSchema.optional(),
		config: z.object({ writable: z.boolean().optional() }).strict().optional(),
		auth: authSchema.optional(),
		admin: adminSchema.optional(),
		sessions: sessionsSchema.optional(),
		branding: brandingSchema.optional(),
		portal: portalSchema.optional(),
		accounts: accountsSchema.optional(),
		clients: z.record(key, clientSchema).optional(),
		bookmarks: z.record(key, bookmarkSchema).optional(),
		groups: z.record(key, groupSchema).optional(),
		attributes: z.record(key, attributeSchema).optional(),
		upstreams: z.record(key, upstreamSchema).optional(),
		forward_auth: forwardAuthSchema.optional(),
		ldap: ldapSchema.optional(),
		smtp: smtpSchema.optional(),
		webhooks: z.record(key, webhookSchema).optional(),
		ops: opsSchema.optional()
	})
	.strict();

export type FileConfig = z.infer<typeof fileSchema>;
export type ClientConfig = z.infer<typeof clientSchema>;
export type GroupConfig = z.infer<typeof groupSchema>;
export type AttributeConfig = z.infer<typeof attributeSchema>;
export type UpstreamConfig = z.infer<typeof upstreamSchema>;
export type ForwardAuthRule = z.infer<typeof forwardAuthRule>;
export type BookmarkConfig = z.infer<typeof bookmarkSchema>;
export type Permission = z.infer<typeof permissionSchema>;
export type WebhookConfig = z.infer<typeof webhookSchema>;

/** Maps merged across files: the same key in two files is an error. */
export const MAP_SECTIONS = [
	'clients',
	'bookmarks',
	'groups',
	'attributes',
	'upstreams',
	'webhooks'
] as const;
/** Object sections merged key-by-key: the same leaf in two files is an error. */
export const OBJECT_SECTIONS = [
	'server',
	'config',
	'auth',
	'admin',
	'sessions',
	'branding',
	'portal',
	'accounts',
	'ldap',
	'smtp',
	'ops'
] as const;

/** Standard OIDC claims that attributes may not shadow. */
export const RESERVED_CLAIMS = new Set([
	'sub',
	'iss',
	'aud',
	'exp',
	'iat',
	'auth_time',
	'nonce',
	'acr',
	'amr',
	'azp',
	'sid',
	'name',
	'given_name',
	'family_name',
	'middle_name',
	'nickname',
	'preferred_username',
	'profile',
	'picture',
	'website',
	'email',
	'email_verified',
	'gender',
	'birthdate',
	'zoneinfo',
	'locale',
	'phone_number',
	'phone_number_verified',
	'address',
	'updated_at',
	'groups'
]);
