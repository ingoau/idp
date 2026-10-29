import { describe, expect, it } from 'vitest';
import { generalizedTime, groupUuid } from './directory.ts';

describe('directory helpers', () => {
	it('derives stable v5-style group UUIDs', () => {
		const a = groupUuid('family');
		expect(a).toBe(groupUuid('family'));
		expect(a).not.toBe(groupUuid('admins'));
		expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	});
	it('formats generalized time', () => {
		expect(generalizedTime(Date.UTC(2026, 0, 31, 9, 30, 5, 123))).toBe('20260131093005Z');
	});
});
