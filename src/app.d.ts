import type { Runtime } from '#lib/server/runtime.ts';
import type { SessionWithUser } from '#lib/server/auth/sessions.ts';
import type { Permissions } from '#lib/server/services/directory.ts';

declare global {
	namespace App {
		interface Error {
			message: string;
			ref?: string;
			status?: number;
		}
		interface Locals {
			rt: Runtime;
			ip: string;
			userAgent: string | null;
			session: SessionWithUser | null;
			sessionToken: string | null;
			groups: string[];
			perms: Permissions;
			interaction: { uid: string; details: InteractionDetails } | null;
			interactionError: string | null;
			untrustedForward: boolean;
		}
	}
	interface InteractionDetails {
		uid: string;
		prompt: { name: string; reasons: string[]; details: Record<string, unknown> };
		params: Record<string, string | undefined>;
		session?: { accountId?: string };
		lastSubmission?: Record<string, unknown>;
		returnTo: string;
	}
}

export {};
