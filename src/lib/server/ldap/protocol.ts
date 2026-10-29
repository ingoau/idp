// LDAPv3 messages (RFC 4511) on top of ber.ts: decoding the requests we serve, encoding
// responses, search filters (BER and RFC 4515 strings), DNs and filter evaluation.
import {
	BerError,
	T,
	children,
	enc,
	expectTag,
	parse,
	readBool,
	readInt,
	readString,
	type Element
} from './ber.ts';

export const Op = {
	BindRequest: 0x60,
	BindResponse: 0x61,
	UnbindRequest: 0x42,
	SearchRequest: 0x63,
	SearchResultEntry: 0x64,
	SearchResultDone: 0x65,
	ModifyRequest: 0x66,
	ModifyResponse: 0x67,
	AddRequest: 0x68,
	AddResponse: 0x69,
	DelRequest: 0x4a,
	DelResponse: 0x6b,
	ModifyDNRequest: 0x6c,
	ModifyDNResponse: 0x6d,
	CompareRequest: 0x6e,
	CompareResponse: 0x6f,
	AbandonRequest: 0x50,
	ExtendedRequest: 0x77,
	ExtendedResponse: 0x78
} as const;

/** Response tag for write operations we refuse. */
export const RESPONSE_FOR: Record<number, number> = {
	[Op.ModifyRequest]: Op.ModifyResponse,
	[Op.AddRequest]: Op.AddResponse,
	[Op.DelRequest]: Op.DelResponse,
	[Op.ModifyDNRequest]: Op.ModifyDNResponse,
	[Op.CompareRequest]: Op.CompareResponse
};

export const Result = {
	success: 0,
	operationsError: 1,
	protocolError: 2,
	sizeLimitExceeded: 4,
	authMethodNotSupported: 7,
	unavailableCriticalExtension: 12,
	noSuchObject: 32,
	invalidDNSyntax: 34,
	invalidCredentials: 49,
	insufficientAccessRights: 50,
	busy: 51,
	unavailable: 52,
	unwillingToPerform: 53,
	other: 80
} as const;

export const OID = {
	whoAmI: '1.3.6.1.4.1.4203.1.11.3',
	startTls: '1.3.6.1.4.1.1466.20037',
	noticeOfDisconnection: '1.3.6.1.4.1.1466.20036',
	pagedResults: '1.2.840.113556.1.4.319'
} as const;

export type Scope = 'base' | 'one' | 'sub';
const SCOPES: Scope[] = ['base', 'one', 'sub'];

export type Filter =
	| { type: 'and'; filters: Filter[] }
	| { type: 'or'; filters: Filter[] }
	| { type: 'not'; filter: Filter }
	| { type: 'eq' | 'ge' | 'le' | 'approx'; attr: string; value: string }
	| { type: 'substr'; attr: string; initial?: string; any: string[]; final?: string }
	| { type: 'present'; attr: string }
	| { type: 'ext'; attr?: string; rule?: string; value: string };

export interface Control {
	type: string;
	critical: boolean;
	value?: Buffer;
}

export type Operation =
	| { kind: 'bind'; version: number; name: string; simple?: string; sasl?: string }
	| { kind: 'unbind' }
	| {
			kind: 'search';
			base: string;
			scope: Scope;
			sizeLimit: number;
			timeLimit: number;
			typesOnly: boolean;
			filter: Filter;
			attributes: string[];
	  }
	| { kind: 'abandon'; id: number }
	| { kind: 'extended'; oid: string; value?: Buffer }
	| { kind: 'other'; tag: number };

export interface Message {
	id: number;
	op: Operation;
	controls: Control[];
}

// Decoding -----------------------------------------------------------------

export function decodeMessage(buf: Buffer): Message {
	const root = expectTag(parse(buf), T.SEQUENCE, 'LDAPMessage');
	const [idEl, opEl, ...rest] = children(root);
	const id = readInt(expectTag(idEl, T.INTEGER, 'messageID'));
	if (!opEl) throw new BerError('missing protocolOp');
	const controls = rest.find((e) => e.tag === 0xa0)
		? decodeControls(rest.find((e) => e.tag === 0xa0)!)
		: [];
	return { id, op: decodeOp(opEl), controls };
}

function decodeControls(el: Element): Control[] {
	return children(el).map((c) => {
		const parts = children(expectTag(c, T.SEQUENCE, 'Control'));
		const type = readString(expectTag(parts[0], T.OCTET_STRING, 'controlType'));
		let critical = false;
		let value: Buffer | undefined;
		for (const p of parts.slice(1)) {
			if (p.tag === T.BOOLEAN) critical = readBool(p);
			else if (p.tag === T.OCTET_STRING) value = p.value;
		}
		return { type, critical, value };
	});
}

function decodeOp(el: Element): Operation {
	switch (el.tag) {
		case Op.BindRequest: {
			const [v, name, auth] = children(el);
			const op: Operation = {
				kind: 'bind',
				version: readInt(expectTag(v, T.INTEGER, 'version')),
				name: readString(expectTag(name, T.OCTET_STRING, 'name'))
			};
			if (!auth) throw new BerError('missing authentication');
			if (auth.tag === 0x80) op.simple = readString(auth);
			else if (auth.tag === 0xa3)
				op.sasl = readString(children(auth)[0] ?? { tag: 4, value: Buffer.alloc(0) });
			else throw new BerError('unknown authentication choice');
			return op;
		}
		case Op.UnbindRequest:
			return { kind: 'unbind' };
		case Op.SearchRequest: {
			const [base, scope, , size, time, typesOnly, filter, attrs] = children(el);
			const s = readInt(expectTag(scope, T.ENUMERATED, 'scope'));
			if (!SCOPES[s]) throw new BerError('bad scope');
			return {
				kind: 'search',
				base: readString(expectTag(base, T.OCTET_STRING, 'baseObject')),
				scope: SCOPES[s],
				sizeLimit: readInt(expectTag(size, T.INTEGER, 'sizeLimit')),
				timeLimit: readInt(expectTag(time, T.INTEGER, 'timeLimit')),
				typesOnly: readBool(expectTag(typesOnly, T.BOOLEAN, 'typesOnly')),
				filter: decodeFilter(
					filter ??
						(() => {
							throw new BerError('missing filter');
						})()
				),
				attributes: attrs
					? children(expectTag(attrs, T.SEQUENCE, 'attributes')).map(readString)
					: []
			};
		}
		case Op.AbandonRequest:
			return { kind: 'abandon', id: readInt(el) };
		case Op.ExtendedRequest: {
			const parts = children(el);
			const name = parts.find((p) => p.tag === 0x80);
			if (!name) throw new BerError('missing requestName');
			return {
				kind: 'extended',
				oid: readString(name),
				value: parts.find((p) => p.tag === 0x81)?.value
			};
		}
		default:
			return { kind: 'other', tag: el.tag };
	}
}

function ava(el: Element): { attr: string; value: string } {
	const [a, v] = children(el);
	return {
		attr: readString(expectTag(a, T.OCTET_STRING, 'attributeDesc')),
		value: readString(expectTag(v, T.OCTET_STRING, 'assertionValue'))
	};
}

export function decodeFilter(el: Element, depth = 0): Filter {
	if (depth > 32) throw new BerError('filter nested too deeply');
	switch (el.tag) {
		case 0xa0:
			return { type: 'and', filters: children(el).map((c) => decodeFilter(c, depth + 1)) };
		case 0xa1:
			return { type: 'or', filters: children(el).map((c) => decodeFilter(c, depth + 1)) };
		case 0xa2: {
			const [inner] = children(el);
			if (!inner) throw new BerError('empty not');
			return { type: 'not', filter: decodeFilter(inner, depth + 1) };
		}
		case 0xa3:
			return { type: 'eq', ...ava(el) };
		case 0xa5:
			return { type: 'ge', ...ava(el) };
		case 0xa6:
			return { type: 'le', ...ava(el) };
		case 0xa8:
			return { type: 'approx', ...ava(el) };
		case 0x87:
			return { type: 'present', attr: readString(el) };
		case 0xa4: {
			const [a, subs] = children(el);
			const f: Filter = {
				type: 'substr',
				attr: readString(expectTag(a, T.OCTET_STRING, 'type')),
				any: []
			};
			for (const s of children(expectTag(subs, T.SEQUENCE, 'substrings'))) {
				if (s.tag === 0x80) f.initial = readString(s);
				else if (s.tag === 0x81) f.any.push(readString(s));
				else if (s.tag === 0x82) f.final = readString(s);
			}
			return f;
		}
		case 0xa9: {
			const f: Filter = { type: 'ext', value: '' };
			for (const p of children(el)) {
				if (p.tag === 0x81) f.rule = readString(p);
				else if (p.tag === 0x82) f.attr = readString(p);
				else if (p.tag === 0x83) f.value = readString(p);
			}
			return f;
		}
		default:
			throw new BerError(`unknown filter tag 0x${el.tag.toString(16)}`);
	}
}

// Encoding -----------------------------------------------------------------

export function encodeFilter(f: Filter): Buffer {
	const avaEnc = (tag: number, a: string, v: string) => enc.seq([enc.str(a), enc.str(v)], tag);
	switch (f.type) {
		case 'and':
			return enc.set(f.filters.map(encodeFilter), 0xa0);
		case 'or':
			return enc.set(f.filters.map(encodeFilter), 0xa1);
		case 'not':
			return enc.seq([encodeFilter(f.filter)], 0xa2);
		case 'eq':
			return avaEnc(0xa3, f.attr, f.value);
		case 'ge':
			return avaEnc(0xa5, f.attr, f.value);
		case 'le':
			return avaEnc(0xa6, f.attr, f.value);
		case 'approx':
			return avaEnc(0xa8, f.attr, f.value);
		case 'present':
			return enc.str(f.attr, 0x87);
		case 'substr': {
			const parts: Buffer[] = [];
			if (f.initial !== undefined) parts.push(enc.str(f.initial, 0x80));
			for (const a of f.any) parts.push(enc.str(a, 0x81));
			if (f.final !== undefined) parts.push(enc.str(f.final, 0x82));
			return enc.seq([enc.str(f.attr), enc.seq(parts)], 0xa4);
		}
		case 'ext':
			return enc.seq(
				[
					...(f.rule ? [enc.str(f.rule, 0x81)] : []),
					...(f.attr ? [enc.str(f.attr, 0x82)] : []),
					enc.str(f.value, 0x83)
				],
				0xa9
			);
	}
}

function encodeControls(controls: Control[] | undefined): Buffer[] {
	if (!controls?.length) return [];
	return [
		enc.seq(
			controls.map((c) =>
				enc.seq([
					enc.str(c.type),
					...(c.critical ? [enc.bool(true)] : []),
					...(c.value ? [enc.str(c.value)] : [])
				])
			),
			0xa0
		)
	];
}

export function envelope(id: number, op: Buffer, controls?: Control[]): Buffer {
	return enc.seq([enc.int(id), op, ...encodeControls(controls)]);
}

function ldapResult(code: number, diag: string, matched: string): Buffer[] {
	return [enc.enum(code), enc.str(matched), enc.str(diag)];
}

export function encodeResult(
	id: number,
	tag: number,
	code: number,
	diag = '',
	opts: { matched?: string; controls?: Control[] } = {}
): Buffer {
	return envelope(id, enc.seq(ldapResult(code, diag, opts.matched ?? ''), tag), opts.controls);
}

export function encodeExtendedResponse(
	id: number,
	code: number,
	diag: string,
	opts: { name?: string; value?: string | Buffer } = {}
): Buffer {
	return envelope(
		id,
		enc.seq(
			[
				...ldapResult(code, diag, ''),
				...(opts.name ? [enc.str(opts.name, 0x8a)] : []),
				...(opts.value !== undefined ? [enc.str(opts.value, 0x8b)] : [])
			],
			Op.ExtendedResponse
		)
	);
}

export interface Attr {
	name: string;
	values: string[];
	/** Only returned when asked for by name or with "+". */
	operational?: boolean;
}

export interface Entry {
	dn: string;
	attrs: Attr[];
}

export function encodeEntry(id: number, dn: string, attrs: Attr[], typesOnly = false): Buffer {
	return envelope(
		id,
		enc.seq(
			[
				enc.str(dn),
				enc.seq(
					attrs.map((a) =>
						enc.seq([enc.str(a.name), enc.set(typesOnly ? [] : a.values.map((v) => enc.str(v)))])
					)
				)
			],
			Op.SearchResultEntry
		)
	);
}

/** Simple paged results (RFC 2696) control value. */
export function decodePaged(value: Buffer | undefined): { size: number; cookie: Buffer } | null {
	if (!value) return null;
	const [size, cookie] = children(parse(value));
	return { size: readInt(size), cookie: cookie?.value ?? Buffer.alloc(0) };
}

export function encodePaged(size: number, cookie: Buffer): Buffer {
	return enc.seq([enc.int(size), enc.str(cookie)]);
}

// Client-side helpers (tests and the dev test client) -------------------------

export function encodeBind(id: number, name: string, password: string): Buffer {
	return envelope(
		id,
		enc.seq([enc.int(3), enc.str(name), enc.str(password, 0x80)], Op.BindRequest)
	);
}

export function encodeSearch(
	id: number,
	s: {
		base: string;
		scope?: Scope;
		filter: Filter | string;
		attributes?: string[];
		sizeLimit?: number;
		typesOnly?: boolean;
	},
	controls?: Control[]
): Buffer {
	const filter = typeof s.filter === 'string' ? parseFilter(s.filter) : s.filter;
	return envelope(
		id,
		enc.seq(
			[
				enc.str(s.base),
				enc.enum(SCOPES.indexOf(s.scope ?? 'sub')),
				enc.enum(0),
				enc.int(s.sizeLimit ?? 0),
				enc.int(0),
				enc.bool(s.typesOnly ?? false),
				encodeFilter(filter),
				enc.seq((s.attributes ?? []).map((a) => enc.str(a)))
			],
			Op.SearchRequest
		),
		controls
	);
}

/** Decode a server response (for tests): tag, result code / entry. */
export function decodeResponse(buf: Buffer): {
	id: number;
	tag: number;
	code?: number;
	diag?: string;
	dn?: string;
	attrs?: Attr[];
	value?: string;
	controls: Control[];
} {
	const [idEl, opEl, ctl] = children(parse(buf));
	const id = readInt(idEl);
	const controls = ctl?.tag === 0xa0 ? decodeControls(ctl) : [];
	const parts = children(opEl);
	if (opEl.tag === Op.SearchResultEntry) {
		const attrs = children(parts[1]).map((a) => {
			const [n, vs] = children(a);
			return { name: readString(n), values: children(vs).map(readString) };
		});
		return { id, tag: opEl.tag, dn: readString(parts[0]), attrs, controls };
	}
	return {
		id,
		tag: opEl.tag,
		code: readInt(parts[0]),
		diag: readString(parts[2]),
		value: parts.find((p) => p.tag === 0x8b)
			? readString(parts.find((p) => p.tag === 0x8b)!)
			: undefined,
		controls
	};
}

// Filter strings (RFC 4515) --------------------------------------------------

function unescapeFilterValue(s: string): string {
	const bytes: number[] = [];
	for (let i = 0; i < s.length; i++) {
		if (s[i] === '\\' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) {
			bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
			i += 2;
		} else bytes.push(...Buffer.from(s[i], 'utf8'));
	}
	return Buffer.from(bytes).toString('utf8');
}

export function escapeFilterValue(s: string): string {
	return s.replace(/[*()\\\0]/g, (c) => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

export function parseFilter(input: string): Filter {
	let pos = 0;
	const s = input.trim();
	const fail = (msg: string): never => {
		throw new BerError(`bad filter at ${pos}: ${msg}`);
	};
	const parseOne = (): Filter => {
		if (s[pos] !== '(') fail('expected (');
		pos++;
		let f: Filter;
		const c = s[pos];
		if (c === '&' || c === '|') {
			pos++;
			const filters: Filter[] = [];
			while (s[pos] === '(') filters.push(parseOne());
			f = { type: c === '&' ? 'and' : 'or', filters };
		} else if (c === '!') {
			pos++;
			f = { type: 'not', filter: parseOne() };
		} else {
			const end = s.indexOf(')', pos);
			if (end < 0) fail('missing )');
			const item = s.slice(pos, end);
			pos = end;
			const m = /^([^=<>~:]+)(=|>=|<=|~=)(.*)$/s.exec(item);
			if (!m) fail(`can't read "${item}"`);
			const [, attr, opr, raw] = m!;
			if (opr === '=' && raw === '*') f = { type: 'present', attr };
			else if (opr === '=' && raw.includes('*')) {
				const parts = raw.split('*');
				f = {
					type: 'substr',
					attr,
					initial: parts[0] ? unescapeFilterValue(parts[0]) : undefined,
					any: parts.slice(1, -1).filter(Boolean).map(unescapeFilterValue),
					final: parts[parts.length - 1] ? unescapeFilterValue(parts[parts.length - 1]) : undefined
				};
			} else
				f = {
					type: opr === '=' ? 'eq' : opr === '>=' ? 'ge' : opr === '<=' ? 'le' : 'approx',
					attr,
					value: unescapeFilterValue(raw)
				};
		}
		if (s[pos] !== ')') fail('expected )');
		pos++;
		return f;
	};
	if (!s.startsWith('(')) return parseFilter(`(${s})`);
	const f = parseOne();
	if (pos !== s.length) fail('trailing characters');
	return f;
}

export function formatFilter(f: Filter): string {
	switch (f.type) {
		case 'and':
			return `(&${f.filters.map(formatFilter).join('')})`;
		case 'or':
			return `(|${f.filters.map(formatFilter).join('')})`;
		case 'not':
			return `(!${formatFilter(f.filter)})`;
		case 'present':
			return `(${f.attr}=*)`;
		case 'eq':
			return `(${f.attr}=${escapeFilterValue(f.value)})`;
		case 'ge':
			return `(${f.attr}>=${escapeFilterValue(f.value)})`;
		case 'le':
			return `(${f.attr}<=${escapeFilterValue(f.value)})`;
		case 'approx':
			return `(${f.attr}~=${escapeFilterValue(f.value)})`;
		case 'substr':
			return `(${f.attr}=${f.initial ? escapeFilterValue(f.initial) : ''}*${f.any.map((a) => escapeFilterValue(a) + '*').join('')}${f.final ? escapeFilterValue(f.final) : ''})`;
		case 'ext':
			return `(${f.attr ?? ''}${f.rule ? ':' + f.rule : ''}:=${escapeFilterValue(f.value)})`;
	}
}

// DNs (RFC 4514, enough of it) -------------------------------------------------

export interface Rdn {
	attr: string;
	value: string;
}

/** Split a DN into RDNs; multi-valued RDNs (a+b) are kept as one joined value. */
export function parseDn(dn: string): Rdn[] {
	const out: Rdn[] = [];
	if (!dn.trim()) return out;
	let cur = '';
	const parts: string[] = [];
	for (let i = 0; i < dn.length; i++) {
		const ch = dn[i];
		if (ch === '\\' && i + 1 < dn.length) {
			cur += ch + dn[i + 1];
			i++;
		} else if (ch === ',' || ch === ';') {
			parts.push(cur);
			cur = '';
		} else cur += ch;
	}
	parts.push(cur);
	for (const p of parts) {
		const eq = p.indexOf('=');
		if (eq <= 0) throw new BerError(`invalid DN component "${p}"`);
		out.push({ attr: p.slice(0, eq).trim(), value: unescapeDnValue(p.slice(eq + 1).trim()) });
	}
	return out;
}

function unescapeDnValue(v: string): string {
	const bytes: number[] = [];
	for (let i = 0; i < v.length; i++) {
		if (v[i] === '\\') {
			const hex = v.slice(i + 1, i + 3);
			if (/^[0-9a-fA-F]{2}$/.test(hex)) {
				bytes.push(parseInt(hex, 16));
				i += 2;
			} else if (i + 1 < v.length) {
				bytes.push(...Buffer.from(v[i + 1], 'utf8'));
				i++;
			}
		} else bytes.push(...Buffer.from(v[i], 'utf8'));
	}
	return Buffer.from(bytes).toString('utf8');
}

export function escapeDnValue(v: string): string {
	return v
		.replace(/[\\,+"<>;=]/g, (c) => '\\' + c)
		.replace(/^[ #]/, (c) => '\\' + c)
		.replace(/ $/, '\\ ');
}

/** Canonical form for comparisons: lowercase attribute names and values, no extra spaces. */
export function normalizeDn(dn: string): string {
	try {
		return parseDn(dn)
			.map((r) => `${r.attr.toLowerCase()}=${escapeDnValue(r.value.toLowerCase())}`)
			.join(',');
	} catch {
		return dn.trim().toLowerCase();
	}
}

/** Whether `dn` is in scope of a search at `base` (both normalised). */
export function inScope(dn: string, base: string, scope: Scope): boolean {
	if (scope === 'base') return dn === base;
	if (!base) return scope === 'sub' ? true : parseDn(dn).length === 1;
	if (!dn.endsWith(',' + base)) return scope === 'sub' && dn === base;
	if (scope === 'sub') return true;
	const head = dn.slice(0, dn.length - base.length - 1);
	return parseDn(head).length === 1;
}

// Filter evaluation ----------------------------------------------------------

/** Matching rules an extensible filter may name that we treat as equality. */
const EQUALITY_RULES = new Set([
	'1.2.840.113556.1.4.1941', // LDAP_MATCHING_RULE_IN_CHAIN
	'2.5.13.0',
	'objectidentifiermatch',
	'2.5.13.1',
	'distinguishednamematch',
	'2.5.13.2',
	'caseignorematch',
	'2.5.13.5',
	'caseexactmatch',
	'2.5.13.14',
	'integermatch'
]);

/** Attributes holding DNs: compared in normalised form. */
const DN_ATTRS = new Set(['member', 'uniquemember', 'memberof', 'entrydn', 'namingcontexts']);

function values(e: Entry, attr: string): string[] | undefined {
	const n = attr.toLowerCase();
	if (n === 'entrydn') return [e.dn];
	return e.attrs.find((a) => a.name.toLowerCase() === n)?.values;
}

function norm(attr: string, v: string): string {
	return DN_ATTRS.has(attr.toLowerCase())
		? normalizeDn(v)
		: v.trim().toLowerCase().replace(/\s+/g, ' ');
}

function compare(a: string, b: string): number {
	if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) return Number(a) - Number(b);
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Three-valued filter evaluation: true, false or undefined (RFC 4511 4.5.1.7). */
export function evaluate(f: Filter, e: Entry): boolean | undefined {
	switch (f.type) {
		case 'and': {
			let r: boolean | undefined = true;
			for (const x of f.filters) {
				const v = evaluate(x, e);
				if (v === false) return false;
				if (v === undefined) r = undefined;
			}
			return r;
		}
		case 'or': {
			let r: boolean | undefined = false;
			for (const x of f.filters) {
				const v = evaluate(x, e);
				if (v === true) return true;
				if (v === undefined) r = undefined;
			}
			return r;
		}
		case 'not': {
			const v = evaluate(f.filter, e);
			return v === undefined ? undefined : !v;
		}
		case 'present':
			return f.attr.toLowerCase() === 'objectclass' || !!values(e, f.attr)?.length;
		case 'eq':
		case 'approx': {
			const vs = values(e, f.attr);
			if (!vs) return false;
			const want = norm(f.attr, f.value);
			return vs.some((v) => norm(f.attr, v) === want);
		}
		case 'ge':
		case 'le': {
			const vs = values(e, f.attr);
			if (!vs) return false;
			const want = norm(f.attr, f.value);
			return vs.some((v) => {
				const c = compare(norm(f.attr, v), want);
				return f.type === 'ge' ? c >= 0 : c <= 0;
			});
		}
		case 'substr': {
			const vs = values(e, f.attr);
			if (!vs) return false;
			// Same case and space folding as equality (caseIgnoreSubstringsMatch).
			const fold = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');
			const initial = f.initial !== undefined ? fold(f.initial) : undefined;
			const final = f.final !== undefined ? fold(f.final) : undefined;
			return vs.some((raw) => {
				let v = fold(raw.trim());
				if (initial !== undefined) {
					if (!v.startsWith(initial)) return false;
					v = v.slice(initial.length);
				}
				if (final !== undefined) {
					if (!v.endsWith(final)) return false;
					v = v.slice(0, v.length - final.length);
				}
				for (const a of f.any.map(fold)) {
					const i = v.indexOf(a);
					if (i < 0) return false;
					v = v.slice(i + a.length);
				}
				return true;
			});
		}
		case 'ext': {
			// `(uid:=x)` and `(uid:caseIgnoreMatch:=x)` are equality. Groups are flat, so
			// LDAP_MATCHING_RULE_IN_CHAIN on memberOf/member is plain equality too.
			if (!f.attr) return undefined;
			if (f.rule && !EQUALITY_RULES.has(f.rule.toLowerCase())) return undefined;
			return evaluate({ type: 'eq', attr: f.attr, value: f.value }, e);
		}
	}
}

export function matches(f: Filter, e: Entry): boolean {
	return evaluate(f, e) === true;
}

/** Which attributes to return for a requested list ("*", "+", "1.1", names). */
export function selectAttributes(attrs: Attr[], requested: string[]): Attr[] {
	const req = requested.map((r) => r.toLowerCase());
	const onlyNoAttrs = req.length > 0 && req.every((r) => r === '1.1');
	if (onlyNoAttrs) return [];
	const all = req.length === 0 || req.includes('*');
	const ops = req.includes('+');
	return attrs.filter((a) => {
		const n = a.name.toLowerCase();
		if (req.includes(n)) return true;
		return a.operational ? ops : all;
	});
}
