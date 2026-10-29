import { describe, expect, it } from 'vitest';
import { load } from './test-helpers.ts';
import { formatPlan, plan, summarize } from './plan.ts';

const base = (groups: string, clients: string) => ({
	'a.yaml': `version: 1\ngroups:\n${groups}\nclients:\n${clients}\n`
});

describe('idp plan', () => {
	const before = load(
		base(
			'  admins:\n    permissions: [admin]\n  fam: {}',
			'  photos:\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [fam]\n    attributes: [quota]\n  wiki:\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]'
		)
	).config;
	const prev = summarize(before);

	it('shows nothing when nothing changed', () => {
		expect(plan(prev, before)).toEqual([]);
		expect(formatPlan([])).toBe('No changes.');
	});

	it('shows renames via renamed_from instead of a delete plus an add', () => {
		const next = load(
			base(
				'  admins:\n    permissions: [admin]\n  family:\n    renamed_from: [fam]',
				'  immich:\n    renamed_from: [photos]\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [family]\n    attributes: [quota]\n  wiki:\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]'
			)
		).config;
		const lines = plan(prev, next);
		expect(lines).toContainEqual({
			op: '>',
			kind: 'group',
			key: 'family',
			detail: 'renamed from fam'
		});
		expect(lines).toContainEqual({
			op: '>',
			kind: 'client',
			key: 'immich',
			detail: 'renamed from photos'
		});
		expect(lines.filter((l) => l.op === '-' || l.op === '+')).toEqual([]);
		expect(formatPlan(lines)).toContain('> group family (renamed from fam)');
	});

	it('without renamed_from it is a delete plus an add', () => {
		const next = load(
			base(
				'  admins:\n    permissions: [admin]\n  family: {}',
				'  photos:\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [family]\n    attributes: [quota]\n  wiki:\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]'
			)
		).config;
		const lines = plan(prev, next);
		expect(lines).toContainEqual({ op: '+', kind: 'group', key: 'family' });
		expect(lines).toContainEqual({ op: '-', kind: 'group', key: 'fam' });
		expect(lines).toContainEqual({
			op: '~',
			kind: 'client',
			key: 'photos',
			detail: 'allowedGroups'
		});
	});

	it('flags attributes newly released to a client', () => {
		const next = load(
			base(
				'  admins:\n    permissions: [admin]\n  fam: {}',
				'  photos:\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [fam]\n    attributes: [quota, household]\n  wiki:\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]'
			)
		).config;
		expect(plan(prev, next)).toContainEqual({
			op: '!',
			kind: 'client',
			key: 'photos',
			detail: 'now releases household'
		});
	});
});
