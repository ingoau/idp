import { describe, expect, it } from 'vitest';
import { load } from './test-helpers.ts';
import { plan, summarize } from './plan.ts';
import { allApps, appsFor, requiredLevel } from '../services/directory.ts';

const errors = <T extends { severity: string }>(ps: T[]) =>
	ps.filter((p) => p.severity === 'error');

const config = (bookmarks: string, extra = '') => ({
	'a.yaml': `
version: 1
portal:
  categories: [Home]
groups:
  admins:
    permissions: [admin]
  family: {}
${extra}
bookmarks:
${bookmarks}
`
});

describe('bookmarks', () => {
	it('resolves with defaults: name from the key, everyone sees it', () => {
		const { config: c, problems } = load(
			config('  family-wiki:\n    url: https://wiki.example/start\n    category: Home')
		);
		expect(errors(problems)).toEqual([]);
		expect(c.bookmarks.get('family-wiki')).toMatchObject({
			key: 'family-wiki',
			name: 'Family Wiki',
			url: 'https://wiki.example/start',
			icon: 'family-wiki',
			category: 'Home',
			allowedGroups: ['*'],
			hidden: false,
			source: { file: 'a.yaml', line: 10 }
		});
	});

	it('only takes http(s) links', () => {
		for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'not a url']) {
			const { problems } = load(config(`  bad:\n    url: "${url}"`));
			expect(errors(problems).length, url).toBeGreaterThan(0);
		}
	});

	it('checks allowed_groups and categories like apps do', () => {
		const { problems } = load(
			config(
				'  wiki:\n    url: https://wiki.example\n    allowed_groups: [famly]\n    category: Hme'
			)
		);
		expect(errors(problems)).toContainEqual(
			expect.objectContaining({ path: 'bookmarks.wiki', message: 'Unknown group "famly"' })
		);
		expect(problems).toContainEqual(
			expect.objectContaining({
				path: 'bookmarks.wiki',
				severity: 'warning',
				message: expect.stringContaining("isn't in portal.categories")
			})
		);
	});

	it('shows as an app to the right groups, and never raises the level', () => {
		const { config: c } = load(
			config(
				'  wiki:\n    url: https://wiki.example\n  router:\n    url: http://192.168.1.1\n    allowed_groups: [admins]',
				'auth:\n  default_level: strong'
			)
		);
		const wiki = allApps(c).find((a) => a.key === 'bm:wiki');
		expect(wiki).toMatchObject({ kind: 'bookmark', url: 'https://wiki.example', level: 'basic' });
		expect(appsFor(c, ['family']).map((a) => a.key)).toEqual(['bm:wiki']);
		expect(appsFor(c, ['admins']).map((a) => a.key)).toEqual(['bm:wiki', 'bm:router']);
		expect(requiredLevel(c, ['family']).level).toBe('basic');
	});

	it('shows up in the plan, also against a summary saved before bookmarks existed', () => {
		const before = load(config('  wiki:\n    url: https://wiki.example')).config;
		const after = load(
			config('  wiki:\n    url: https://wiki.example/new\n  news:\n    url: https://news.example')
		).config;
		const prev = summarize(before);
		expect(plan(prev, after)).toEqual(
			expect.arrayContaining([
				{ op: '~', kind: 'bookmark', key: 'wiki', detail: 'url' },
				{ op: '+', kind: 'bookmark', key: 'news' }
			])
		);
		const { bookmarks: _b, ...old } = prev;
		expect(plan(old, before)).toEqual([{ op: '+', kind: 'bookmark', key: 'wiki' }]);
	});
});
