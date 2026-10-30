import { describe, expect, it } from 'vitest';
import { cell } from './admin-activity.ts';

describe('activity CSV cells', () => {
	it('keeps formula-looking values as text', () => {
		expect(cell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
		expect(cell('+1')).toBe("'+1");
		expect(cell('-2')).toBe("'-2");
		expect(cell('@SUM(A1)')).toBe("'@SUM(A1)");
		expect(cell('\tx')).toBe("'\tx");
	});
	it('leaves ordinary values alone', () => {
		expect(cell('Ingo Wolf')).toBe('Ingo Wolf');
		expect(cell(null)).toBe('');
		expect(cell('a,b')).toBe('"a,b"');
	});
});

describe('startOfToday', () => {
	it('uses the viewer time zone', async () => {
		const { startOfToday } = await import('./admin-data.ts');
		// 2026-10-30 01:30 in Sydney (UTC+11) is 2026-10-29 14:30 UTC.
		const now = Date.UTC(2026, 9, 29, 14, 30, 0);
		expect(new Date(startOfToday('Australia/Sydney', now)).toISOString()).toBe(
			'2026-10-29T13:00:00.000Z'
		);
		expect(new Date(startOfToday('UTC', now)).toISOString()).toBe('2026-10-29T00:00:00.000Z');
	});
});
