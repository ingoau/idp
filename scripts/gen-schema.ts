// Generates the JSON Schema editors use for config.d files (yaml-language-server), from the
// same zod schema the server validates with. Runs before `vite dev` and `vite build`; the
// file is committed and served by every instance at /schema/v1.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { fileSchema } from '../src/lib/server/config/schema.ts';

export const SCHEMA_FILE = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../static/schema/v1.json'
);

export function schemaText(): string {
	const schema = z.toJSONSchema(fileSchema, {
		target: 'draft-7',
		io: 'input',
		unrepresentable: 'any'
	}) as Record<string, unknown>;
	const doc = {
		$schema: 'http://json-schema.org/draft-07/schema#',
		title: 'idp config file (version 1)',
		description:
			'One file in config.d. Every key is optional; files are merged. Start each file with `version: 1`.',
		...Object.fromEntries(Object.entries(schema).filter(([k]) => k !== '$schema'))
	};
	return JSON.stringify(doc, null, '\t') + '\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const text = schemaText();
	fs.mkdirSync(path.dirname(SCHEMA_FILE), { recursive: true });
	if (!fs.existsSync(SCHEMA_FILE) || fs.readFileSync(SCHEMA_FILE, 'utf8') !== text) {
		fs.writeFileSync(SCHEMA_FILE, text);
		console.log(`wrote ${path.relative(process.cwd(), SCHEMA_FILE)}`);
	}
}
