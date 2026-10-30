// The idp version: package.json's, unless IDP_VERSION says otherwise (say, a CI build tag).
import pkg from '../../../package.json' with { type: 'json' };

export function idpVersion(env = process.env): string {
	return env.IDP_VERSION || pkg.version;
}
