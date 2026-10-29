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
			from: 'fam',
			detail: 'renamed from fam'
		});
		expect(lines).toContainEqual({
			op: '>',
			kind: 'client',
			key: 'immich',
			from: 'photos',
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

	it('maps every old name of a rename chain', () => {
		const next = load(
			base(
				'  admins:\n    permissions: [admin]\n  fam: {}',
				'  docs:\n    renamed_from: [wiki, notes]\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]\n  photos:\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [fam]\n    attributes: [quota]'
			)
		).config;
		// wiki is applied (renamed to notes, then docs, in one go).
		expect(plan(prev, next).filter((l) => l.op !== '!')).toEqual([
			{ op: '>', kind: 'client', key: 'docs', from: 'wiki', detail: 'renamed from wiki' }
		]);
		// An applied summary that already had the intermediate name.
		const mid = summarize(
			load(
				base(
					'  admins:\n    permissions: [admin]\n  fam: {}',
					'  notes:\n    renamed_from: [wiki]\n    redirect_uris: [https://w.example/cb]\n    allowed_groups: [admins]\n  photos:\n    redirect_uris: [https://p.example/cb]\n    allowed_groups: [fam]\n    attributes: [quota]'
				)
			).config
		);
		expect(
			plan(mid, next)
				.filter((l) => l.op === '>')
				.map((l) => l.from)
		).toEqual(['notes']);
		// Old keys keep working as client IDs, and the secret comes from the oldest.
		const docs = next.clients.get('docs')!;
		expect(docs.ids).toEqual(['docs', 'wiki', 'notes']);
		expect(docs.secretId).toBe('wiki');
	});
});

describe('forward auth paths', () => {
	it('resolves per-path allowed_groups to allowedGroups', () => {
		const { config } = load({
			'a.yaml': `version: 1
groups:
  admins:
    permissions: [admin]
forward_auth:
  domains:
    - domain: home.example
  rules:
    - host: app.home.example
      allowed_groups: ['*']
      paths:
        - path: /admin
          allowed_groups: [admins]
          level: strong
`
		});
		expect(config.forwardAuth.rules[0].paths).toEqual([
			{ path: '/admin', allowedGroups: ['admins'], level: 'strong' }
		]);
	});
});
