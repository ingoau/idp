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
