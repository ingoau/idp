// Minimal BER (X.690) for LDAPv3: definite lengths, single-byte tags, the handful of
// universal types LDAP uses. Decoding works on complete buffers; `frameLength` tells the
// connection reader when a whole message has arrived.

export class BerError extends Error {}

/** One TLV: `tag` is the full identifier octet, `value` the content octets. */
export interface Element {
	tag: number;
	value: Buffer;
}

export const T = {
	BOOLEAN: 0x01,
	INTEGER: 0x02,
	OCTET_STRING: 0x04,
	NULL: 0x05,
	ENUMERATED: 0x0a,
	SEQUENCE: 0x30,
	SET: 0x31
} as const;

/** Largest LDAP message we accept (requests are small; this guards memory). */
export const MAX_MESSAGE = 256 * 1024;

function readHeader(buf: Buffer, pos: number): { tag: number; len: number; start: number } | null {
	if (pos >= buf.length) return null;
	const tag = buf[pos];
	if ((tag & 0x1f) === 0x1f) throw new BerError('multi-byte tags are not supported');
	if (pos + 1 >= buf.length) return null;
	const first = buf[pos + 1];
	if (first < 0x80) return { tag, len: first, start: pos + 2 };
	const n = first & 0x7f;
	if (n === 0) throw new BerError('indefinite lengths are not allowed in LDAP');
	if (n > 4) throw new BerError('length too long');
	if (pos + 2 + n > buf.length) return null;
	let len = 0;
	for (let i = 0; i < n; i++) len = len * 256 + buf[pos + 2 + i];
	return { tag, len, start: pos + 2 + n };
}

/** Total byte length of the first TLV in `buf` once it has fully arrived, else null. */
export function frameLength(buf: Buffer, max = MAX_MESSAGE): number | null {
	const h = readHeader(buf, 0);
	if (!h) return null;
	const total = h.start + h.len;
	if (total > max) throw new BerError('message too large');
	return total <= buf.length ? total : null;
}

/** Parse exactly one TLV that spans the whole buffer (or starts at `pos`). */
export function parse(buf: Buffer, pos = 0): Element & { end: number } {
	const h = readHeader(buf, pos);
	if (!h || h.start + h.len > buf.length) throw new BerError('truncated element');
	return { tag: h.tag, value: buf.subarray(h.start, h.start + h.len), end: h.start + h.len };
}

/** The elements inside a constructed element. */
export function children(el: Element): Element[] {
	const out: Element[] = [];
	let pos = 0;
	while (pos < el.value.length) {
		const c = parse(el.value, pos);
		out.push({ tag: c.tag, value: c.value });
		pos = c.end;
	}
	return out;
}

export function expectTag(el: Element | undefined, tag: number, what: string): Element {
	if (!el) throw new BerError(`missing ${what}`);
	if (el.tag !== tag)
		throw new BerError(`${what}: expected tag 0x${tag.toString(16)}, got 0x${el.tag.toString(16)}`);
	return el;
}

export function readInt(el: Element): number {
	const v = el.value;
	if (v.length === 0 || v.length > 6) throw new BerError('bad integer');
	let n = 0;
	for (const b of v) n = n * 256 + b;
	// Two's complement for negative numbers.
	return v[0] & 0x80 ? n - 2 ** (8 * v.length) : n;
}

export function readBool(el: Element): boolean {
	if (el.value.length !== 1) throw new BerError('bad boolean');
	return el.value[0] !== 0;
}

export function readString(el: Element): string {
	return el.value.toString('utf8');
}

// Encoding -----------------------------------------------------------------

function lengthBytes(len: number): Buffer {
	if (len < 0x80) return Buffer.from([len]);
	const bytes: number[] = [];
	for (let n = len; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
	return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, content: Buffer | Buffer[]): Buffer {
	const body = Array.isArray(content) ? Buffer.concat(content) : content;
	return Buffer.concat([Buffer.from([tag]), lengthBytes(body.length), body]);
}

function intBytes(n: number): Buffer {
	if (!Number.isSafeInteger(n)) throw new BerError('integer out of range');
	const bytes: number[] = [];
	let v = n;
	// Minimal two's complement.
	for (;;) {
		const b = ((v % 256) + 256) % 256;
		bytes.unshift(b);
		v = Math.floor(v / 256);
		if ((v === 0 && (b & 0x80) === 0) || (v === -1 && (b & 0x80) !== 0)) break;
	}
	return Buffer.from(bytes);
}

export const enc = {
	int: (n: number, tag: number = T.INTEGER) => tlv(tag, intBytes(n)),
	enum: (n: number, tag: number = T.ENUMERATED) => tlv(tag, intBytes(n)),
	bool: (b: boolean, tag: number = T.BOOLEAN) => tlv(tag, Buffer.from([b ? 0xff : 0x00])),
	str: (s: string | Buffer, tag: number = T.OCTET_STRING) =>
		tlv(tag, typeof s === 'string' ? Buffer.from(s, 'utf8') : s),
	null: (tag: number = T.NULL) => tlv(tag, Buffer.alloc(0)),
	seq: (items: Buffer[], tag: number = T.SEQUENCE) => tlv(tag, items),
	set: (items: Buffer[], tag: number = T.SET) => tlv(tag, items)
};
