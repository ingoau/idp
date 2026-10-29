import { test, expect } from '@playwright/test';

// SvelteKit can skip a layout load when the client says only the page changed
// (`x-sveltekit-invalidated=001`), so every page load must guard itself. Without a session,
// the data endpoints must not carry any admin or portal data.
const pages = [
	'/admin',
	'/admin/people',
	'/admin/groups',
	'/admin/apps',
	'/admin/activity',
	'/admin/config',
	'/',
	'/security',
	'/groups',
	'/profile'
];

for (const path of pages) {
	test(`${path}/__data.json without a session carries no data`, async ({ request }) => {
		for (const inv of ['001', '01', '1', '']) {
			const url = `${path === '/' ? '' : path}/__data.json${inv ? `?x-sveltekit-invalidated=${inv}` : ''}`;
			const res = await request.get(url, { maxRedirects: 0 });
			const body = await res.text();
			expect(body, `${url} leaked data`).not.toMatch(/"stats"|"needs"|"recent"|"people"|"user"/);
			if (res.status() !== 200) continue;
			// A redirect to sign in, or only the root layout (branding) with everything else skipped.
			const json = JSON.parse(body) as { type: string; nodes?: { type: string }[] };
			if (json.type === 'redirect' || json.type === 'error') continue;
			expect(
				json.nodes!.slice(1).every((n) => n.type === 'skip'),
				`${url} leaked data`
			).toBe(true);
		}
	});
}

test('admin CSV export without a session is refused', async ({ request }) => {
	const res = await request.get('/admin/activity/export.csv', { maxRedirects: 0 });
	expect([303, 302, 401, 403]).toContain(res.status());
	expect(await res.text()).not.toMatch(/,ip|user_agent|signin_ok/i);
});
