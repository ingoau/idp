import { describe, expect, it } from 'vitest';
import { BerError, children, enc, frameLength, parse, readInt, readString } from './ber.ts';
import {
	decodeMessage,
	decodePaged,
	decodeResponse,
	encodeBind,
	encodeEntry,
	encodePaged,
	encodeSearch,
	evaluate,
	formatFilter,
	inScope,
	matches,
	normalizeDn,
	parseDn,
	parseFilter,
	selectAttributes,
	Op,
	type Entry
} from './protocol.ts';

describe('BER', () => {
	it('round-trips integers including negatives and edge cases', () => {
		for (const n of [0, 1, 127, 128, 255, 256, 65535, 2 ** 31 - 1, -1, -128, -129, -65536]) {
			expect(readInt(parse(enc.int(n)))).toBe(n);
		}
		expect([...enc.int(128)]).toEqual([0x02, 0x02, 0x00, 0x80]);
		expect([...enc.int(-1)]).toEqual([0x02, 0x01, 0xff]);
	});

	it('uses long-form lengths', () => {
		const s = 'x'.repeat(300);
		const b = enc.str(s);
		expect([...b.subarray(0, 4)]).toEqual([0x04, 0x82, 0x01, 0x2c]);
		expect(readString(parse(b))).toBe(s);
	});

	it('frames partial input', () => {
		const msg = enc.seq([enc.int(1), enc.str('hello')]);
		expect(frameLength(msg.subarray(0, 1))).toBeNull();
		expect(frameLength(msg.subarray(0, 5))).toBeNull();
		expect(frameLength(Buffer.concat([msg, Buffer.from([0x30])]))).toBe(msg.length);
		expect(() => frameLength(Buffer.from([0x30, 0x80]))).toThrow(BerError);
		expect(() => frameLength(Buffer.from([0x30, 0x84, 0x7f, 0xff, 0xff, 0xff]))).toThrow(
			/too large/
		);
	});

	it('walks constructed elements', () => {
		const el = parse(enc.seq([enc.int(5), enc.str('a'), enc.bool(true)]));
		const c = children(el);
		expect(c.map((x) => x.tag)).toEqual([0x02, 0x04, 0x01]);
	});
});

describe('messages', () => {
	it('decodes a simple bind', () => {
		const m = decodeMessage(encodeBind(7, 'uid=sam,ou=people,dc=x', 'pw'));
		expect(m).toEqual({
			id: 7,
			op: { kind: 'bind', version: 3, name: 'uid=sam,ou=people,dc=x', simple: 'pw' },
			controls: []
		});
	});

	it('decodes a search with paged control', () => {
		const m = decodeMessage(
			encodeSearch(
				3,
				{
					base: 'dc=x',
					scope: 'one',
					filter: '(&(objectClass=person)(uid=s*))',
					attributes: ['uid', 'mail'],
					sizeLimit: 10
				},
				[
					{
						type: '1.2.840.113556.1.4.319',
						critical: true,
						value: encodePaged(50, Buffer.alloc(0))
					}
				]
			)
		);
		expect(m.op).toMatchObject({
			kind: 'search',
			base: 'dc=x',
			scope: 'one',
			sizeLimit: 10,
			attributes: ['uid', 'mail']
		});
		expect(m.op.kind === 'search' && formatFilter(m.op.filter)).toBe(
			'(&(objectClass=person)(uid=s*))'
		);
		expect(m.controls[0].critical).toBe(true);
		expect(decodePaged(m.controls[0].value)).toEqual({ size: 50, cookie: Buffer.alloc(0) });
	});

	it('decodes unbind and abandon', () => {
		expect(decodeMessage(enc.seq([enc.int(9), enc.null(0x42)])).op).toEqual({ kind: 'unbind' });
		expect(decodeMessage(enc.seq([enc.int(9), enc.int(4, 0x50)])).op).toEqual({
			kind: 'abandon',
			id: 4
		});
	});

	it('encodes an entry', () => {
		const r = decodeResponse(encodeEntry(2, 'uid=a,dc=x', [{ name: 'cn', values: ['A', 'B'] }]));
		expect(r).toMatchObject({
			id: 2,
			tag: Op.SearchResultEntry,
			dn: 'uid=a,dc=x',
			attrs: [{ name: 'cn', values: ['A', 'B'] }]
		});
	});
});

describe('filters', () => {
	const sam: Entry = {
		dn: 'uid=sam,ou=people,dc=home,dc=example',
		attrs: [
			{ name: 'objectClass', values: ['inetOrgPerson', 'person'] },
			{ name: 'uid', values: ['sam'] },
			{ name: 'cn', values: ['Sam Rivera'] },
			{ name: 'mail', values: ['Sam@Example.com'] },
			{ name: 'memberOf', values: ['cn=family,ou=groups,dc=home,dc=example'] },
			{ name: 'quota', values: ['50'] },
			{ name: 'createTimestamp', values: ['20260101120000Z'], operational: true }
		]
	};
	const t = (f: string) => matches(parseFilter(f), sam);

	it('parses and formats RFC 4515 strings', () => {
		for (const f of [
			'(&(a=1)(|(b=2)(!(c=*))))',
			'(cn=Sam*Riv*ra)',
			'(cn=*era)',
			'(x>=5)',
			'(x<=5)',
			'(x~=y)',
			'(cn=a\\2ab)'
		])
			expect(formatFilter(parseFilter(f))).toBe(f);
		expect(parseFilter('uid=sam')).toEqual({ type: 'eq', attr: 'uid', value: 'sam' });
		expect(() => parseFilter('(&(a=1)')).toThrow();
	});

	it('matches equality case-insensitively, attribute names too', () => {
		expect(t('(UID=SAM)')).toBe(true);
		expect(t('(mail=sam@example.com)')).toBe(true);
		expect(t('(objectclass=PERSON)')).toBe(true);
		expect(t('(uid=alex)')).toBe(false);
	});

	it('normalises DN-valued attributes', () => {
		expect(t('(memberOf=CN=family, OU=groups, DC=home, DC=example)')).toBe(true);
		expect(t('(memberOf=cn=admins,ou=groups,dc=home,dc=example)')).toBe(false);
	});

	it('handles and/or/not/present/substrings/ordering', () => {
		expect(t('(&(objectClass=person)(|(uid=x)(uid=sam)))')).toBe(true);
		expect(t('(!(uid=sam))')).toBe(false);
		expect(t('(mail=*)')).toBe(true);
		expect(t('(telephoneNumber=*)')).toBe(false);
		expect(t('(objectClass=*)')).toBe(true);
		expect(t('(cn=sam*)')).toBe(true);
		expect(t('(cn=*rivera)')).toBe(true);
		expect(t('(cn=s*m*r*a)')).toBe(true);
		expect(t('(cn=s*x*)')).toBe(false);
		expect(t('(quota>=9)')).toBe(true); // numeric, not lexical
		expect(t('(quota<=9)')).toBe(false);
		expect(t('(createTimestamp>=20250101000000Z)')).toBe(true);
		expect(t('(cn~=sam rivera)')).toBe(true);
	});

	it('treats extensible matches on an attribute as equality, unknown rules as undefined', () => {
		const ext = { type: 'ext' as const, attr: 'uid', value: 'sam' };
		expect(evaluate(ext, sam)).toBe(true);
		expect(evaluate({ ...ext, value: 'alex' }, sam)).toBe(false);
		expect(evaluate({ ...ext, rule: 'caseIgnoreMatch' }, sam)).toBe(true);
		// Groups are flat: LDAP_MATCHING_RULE_IN_CHAIN is plain memberOf.
		const chain = {
			type: 'ext' as const,
			attr: 'memberOf',
			rule: '1.2.840.113556.1.4.1941',
			value: 'CN=family,OU=groups,DC=home,DC=example'
		};
		expect(evaluate(chain, sam)).toBe(true);
		const unknown = { type: 'ext' as const, attr: 'uid', rule: '9.9.9', value: 'sam' };
		expect(evaluate(unknown, sam)).toBeUndefined();
		expect(evaluate({ type: 'ext', rule: 'caseIgnoreMatch', value: 'sam' }, sam)).toBeUndefined();
		expect(evaluate({ type: 'or', filters: [unknown, parseFilter('(uid=sam)')] }, sam)).toBe(true);
		expect(evaluate({ type: 'and', filters: [unknown, parseFilter('(uid=x)')] }, sam)).toBe(false);
	});

	it('folds case and spaces in substring filters like equality does', () => {
		const spaced: Entry = { dn: 'x', attrs: [{ name: 'cn', values: ['  Sam   Rivera '] }] };
		expect(matches(parseFilter('(cn=sam riv*)'), spaced)).toBe(true);
		expect(matches(parseFilter('(cn=*M  RIVERA)'), spaced)).toBe(true);
		expect(matches(parseFilter('(cn=*am*iv*)'), spaced)).toBe(true);
	});

	it('selects attributes', () => {
		const names = (req: string[]) => selectAttributes(sam.attrs, req).map((a) => a.name);
		expect(names([])).not.toContain('createTimestamp');
		expect(names(['*'])).toContain('uid');
		expect(names(['+'])).toEqual(['createTimestamp']);
		expect(names(['1.1'])).toEqual([]);
		expect(names(['UID', 'createtimestamp'])).toEqual(['uid', 'createTimestamp']);
	});
});

describe('DNs', () => {
	it('parses escapes and normalises', () => {
		expect(parseDn('cn=Smith\\, John,dc=x')).toEqual([
			{ attr: 'cn', value: 'Smith, John' },
			{ attr: 'dc', value: 'x' }
		]);
		expect(normalizeDn('UID=Sam, OU=People,DC=X')).toBe('uid=sam,ou=people,dc=x');
		expect(normalizeDn('cn=a\\2cb,dc=x')).toBe('cn=a\\,b,dc=x');
	});

	it('scopes', () => {
		const base = 'dc=x';
		expect(inScope('dc=x', base, 'base')).toBe(true);
		expect(inScope('ou=people,dc=x', base, 'one')).toBe(true);
		expect(inScope('uid=a,ou=people,dc=x', base, 'one')).toBe(false);
		expect(inScope('uid=a,ou=people,dc=x', base, 'sub')).toBe(true);
		expect(inScope('dc=x', base, 'sub')).toBe(true);
		expect(inScope('dc=x', base, 'one')).toBe(false);
		expect(inScope('uid=a,ou=people,dc=y', base, 'sub')).toBe(false);
	});
});
