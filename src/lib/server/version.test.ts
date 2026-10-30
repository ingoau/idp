import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { idpVersion } from './version.ts';

describe('idpVersion', () => {
	it('comes from package.json unless IDP_VERSION is set', () => {
		const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
		expect(idpVersion({})).toBe(pkg.version);
		expect(idpVersion({ IDP_VERSION: '' })).toBe(pkg.version);
		expect(idpVersion({ IDP_VERSION: '9.9.9' })).toBe('9.9.9');
	});
});
