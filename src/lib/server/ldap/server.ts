// Read-only LDAP server. Placeholder until the implementation lands.
import type { Runtime } from '../runtime.ts';

export async function startLdap(rt: Runtime) {
	if (rt.config.ldap.enabled) rt.log.warn('LDAP is enabled in config but not implemented yet');
}
