import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCHEMA_FILE, schemaText } from '../../../../scripts/gen-schema.ts';

describe('JSON Schema', () => {
	it('static/schema/v1.json matches the zod schema (run `pnpm schema`)', () => {
		expect(fs.readFileSync(SCHEMA_FILE, 'utf8')).toBe(schemaText());
	});

	it('describes the top-level sections', () => {
		const s = JSON.parse(schemaText());
		expect(s.properties.version.const).toBe(1);
		expect(Object.keys(s.properties)).toEqual(
			expect.arrayContaining(['server', 'clients', 'groups', 'attributes', 'forward_auth'])
		);
		expect(s.additionalProperties).toBe(false);
	});
});
