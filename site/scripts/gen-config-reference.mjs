// Generates src/content/docs/reference/configuration.md from the published JSON Schema
// (../static/schema/v1.json, generated from the zod schema) plus the descriptions in
// config-docs.mjs. Every option in the schema gets a row; undocumented ones are reported,
// and `--strict` turns that into a failure. Runs before `astro dev` / `astro build`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { options, sections } from './config-docs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaFile = path.resolve(here, '../../static/schema/v1.json');
const out = path.resolve(here, '../src/content/docs/reference/configuration.md');
const strict = process.argv.includes('--strict');

const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
const used = new Set();
const missing = [];

const isDuration = (s) =>
	Array.isArray(s.anyOf) &&
	s.anyOf.length === 2 &&
	s.anyOf.some((x) => x.type === 'integer') &&
	s.anyOf.some((x) => x.pattern?.includes('(s|m|h|d|w)'));
const refKeys = (s) =>
	Array.isArray(s.anyOf)
		? s.anyOf.map((x) => (x.type === 'object' ? Object.keys(x.properties ?? {}).join('') : x.type))
		: [];

/** A short type label for one schema node. */
function typeOf(s) {
	if (!s) return '';
	if (isDuration(s)) return 'duration';
	if (s.const !== undefined) return `\`${JSON.stringify(s.const)}\``;
	if (s.enum) return s.enum.map((v) => `\`${v}\``).join(' \\| ');
	if (s.anyOf) {
		const k = refKeys(s);
		if (k.every((x) => ['file', 'env', 'hash'].includes(x)))
			return 'secret ref `{file}` \\| `{env}` \\| `{hash}`';
		if (k.includes('string') && k.includes('file') && k.includes('env'))
			return 'string \\| `{file}` \\| `{env}`';
		return [...new Set(s.anyOf.map(typeOf))].join(' \\| ');
	}
	if (s.type === 'array') {
		const inner = s.items ? typeOf(s.items) : 'any';
		if (s.items?.type === 'object') return 'list of objects';
		return `list of ${inner === 'string' ? 'strings' : inner}`;
	}
	if (s.type === 'string' && s.format === 'uri') return 'URL';
	if (s.type === 'integer') {
		const r = [
			s.minimum !== undefined && s.minimum > -1e15 ? `≥ ${s.minimum}` : '',
			s.maximum !== undefined && s.maximum < 1e15 ? `≤ ${s.maximum}` : ''
		].filter(Boolean);
		return 'integer' + (r.length ? ` (${r.join(', ')})` : '');
	}
	if (s.type === 'number') {
		const r = [
			s.minimum !== undefined ? `${s.minimum}` : '',
			s.maximum !== undefined ? `${s.maximum}` : ''
		];
		return s.minimum !== undefined && s.maximum !== undefined
			? `number (${r.join('–')})`
			: 'number';
	}
	if (s.type === 'object')
		return s.additionalProperties && typeof s.additionalProperties === 'object' ? 'map' : 'object';
	return s.type ?? '';
}

/** Flatten a schema node into rows of [path, node]. Objects recurse; leaves and lists of scalars are rows. */
function walk(s, p, rows) {
	if (!s) return;
	// forward_auth: a list of rules, or { domains, rules }. Document the object form.
	if (s.anyOf && s.anyOf.some((x) => x.type === 'object' && x.properties?.rules)) {
		walk(
			s.anyOf.find((x) => x.type === 'object'),
			p,
			rows
		);
		return;
	}
	if (
		s.type === 'object' &&
		s.properties &&
		!(s.additionalProperties && typeof s.additionalProperties === 'object')
	) {
		if (options[p]) rows.push([p, s, true]);
		for (const [k, v] of Object.entries(s.properties)) walk(v, p ? `${p}.${k}` : k, rows);
		return;
	}
	if (s.type === 'object' && s.additionalProperties && typeof s.additionalProperties === 'object') {
		walk(s.additionalProperties, `${p}.<id>`, rows);
		return;
	}
	if (s.type === 'array' && s.items?.type === 'object' && s.items.properties) {
		rows.push([`${p}[]`, s, false]);
		for (const [k, v] of Object.entries(s.items.properties)) walk(v, `${p}[].${k}`, rows);
		return;
	}
	if (
		s.type === 'array' &&
		s.items?.anyOf?.every((x) => x.type === 'object') &&
		!s.items.anyOf.some((x) => x.properties?.manage_members)
	) {
		// group_sync.map: one of several small objects; document their keys together.
		rows.push([`${p}[]`, s, false]);
		const keys = new Map();
		for (const alt of s.items.anyOf)
			for (const [k, v] of Object.entries(alt.properties ?? {})) keys.set(k, v);
		for (const [k, v] of keys) walk(v, `${p}[].${k}`, rows);
		return;
	}
	rows.push([p, s, false]);
}

const esc = (t) =>
	String(t)
		.replace(/(?<!\\)\|/g, '\\|')
		.replace(/\n/g, ' ');

function row(p, s, section, container) {
	const doc = options[p];
	if (doc) used.add(p);
	else if (!container) missing.push(p);
	const name = p.slice(section.length).replace(/^\./, '') || section;
	let type = typeOf(s);
	if (p.endsWith('permissions')) type = 'list of permissions';
	const required = (doc?.d ?? '').includes('**Required');
	const text = (doc?.d ?? '').replace(/\s*\*\*Required\.?\*\*\s*/, ' ').trim();
	const meta = [type, doc?.def ? `default ${doc.def}` : ''].filter(Boolean).join(' · ');
	return `| \`${name}\`${required ? ' <span class="req">required</span>' : ''}<br/><span class="opt-meta">${esc(meta)}</span> | ${esc(text)} |`;
}

let md = `---
title: Configuration
description: Every option in config.d, generated from the published JSON Schema.
---

<!-- Generated by site/scripts/gen-config-reference.mjs from static/schema/v1.json. Edit config-docs.mjs, not this file. -->

idp reads every \`*.yaml\` file under \`config.d/\` (any names, any nesting) and merges them. Maps
(\`clients\`, \`groups\`, \`attributes\`, \`upstreams\`, \`webhooks\`) and settings sections are merged key
by key; the same key in two files is an error naming both places. See [Config as code](/concepts/config-as-code/).

Start each file with the version and a schema line, so editors with the YAML language server complete
and check options as you type:

\`\`\`yaml
# yaml-language-server: $schema=https://id.home.example/schema/v1.json
version: 1
\`\`\`

Your idp serves the schema at \`/schema/v1.json\`.

**Durations** are a number of seconds or a string like \`30s\`, \`15m\`, \`12h\`, \`7d\` or \`2w\`.
**Secret references** read a value from a file (\`{ file: /run/secrets/x }\`, e.g. a Docker secret) or an
environment variable (\`{ env: NAME }\`); \`{ hash: … }\` stores only a hash where idp just needs to verify.
**Levels** are \`basic\`, \`mfa\` or \`strong\`.

`;

const order = Object.keys(sections);
for (const top of order) {
	const s = schema.properties[top];
	if (!s) {
		console.warn(`config-docs: section "${top}" is not in the schema`);
		continue;
	}
	const sec = sections[top];
	md += `## \`${top}\`\n\n${sec.intro}\n\n`;
	if (sec.example) md += '```yaml\n' + sec.example + '\n```\n\n';
	if (top === 'version') {
		used.add('version');
		continue;
	}
	const rows = [];
	walk(s, top, rows);
	md += '| Option | Description |\n| --- | --- |\n';
	for (const [p, node, container] of rows) {
		if (container && !options[p]) continue;
		md += row(p, node, top, container) + '\n';
	}
	md += '\n';
}
for (const top of Object.keys(schema.properties)) {
	if (!order.includes(top) && top !== '$schema') missing.push(top);
}
used.add('$schema');

const stale = Object.keys(options).filter((k) => !used.has(k));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, md);
console.log(`config reference: ${used.size} options → ${path.relative(process.cwd(), out)}`);
if (missing.length)
	console.warn(`config reference: undocumented options:\n  ${missing.join('\n  ')}`);
if (stale.length)
	console.warn(`config reference: documented but not in the schema:\n  ${stale.join('\n  ')}`);
if (strict && (missing.length || stale.length)) process.exit(1);
