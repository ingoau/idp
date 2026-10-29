import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { ID, dc, enrolPasskey, passThrough, signInWithPassword } from './helpers';

/** The address Docker hands the browser's connections to Caddy from (the network gateway). */
function gatewayIp(): string {
	const out = execFileSync(
		'docker',
		[
			'network',
			'inspect',
			'idp-test-stack_default',
			'--format',
			'{{range .IPAM.Config}}{{.Gateway}} {{end}}'
		],
		{ encoding: 'utf8' }
	);
	return out.trim().split(/\s+/)[0];
}
function caddyIp(): string {
	return execFileSync(
		'docker',
		[
			'inspect',
			'idp-test-stack-caddy-1',
			'--format',
			'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'
		],
		{ encoding: 'utf8' }
	).trim();
}

test('admin UI behind the proxy: trusted forwarder, real client IP in Activity', async ({
	page,
	context
}) => {
	// A password sign-in first, so Activity has a sign-in from this browser to show.
	await page.goto(`${ID}/signin`);
	await signInWithPassword(page, 'ada');
	await passThrough(page);
	await enrolPasskey(page, context, 'ada');
	await page.goto(`${ID}/admin`);
	await expect(page.getByRole('heading').first()).toBeVisible();
	await expect(page.getByText(/forwarding headers from an address idp doesn’t trust/)).toHaveCount(
		0
	);

	await page.goto(`${ID}/admin/activity`);
	const gw = gatewayIp();
	const caddy = caddyIp();
	expect(gw).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
	// The sign-in we just did is logged with the browser's address as Caddy saw it.
	await expect(page.getByText(new RegExp(`· ${gw.replace(/\./g, '\\.')}$`)).first()).toBeVisible();
	await expect(page.getByText(new RegExp(`· ${caddy.replace(/\./g, '\\.')}$`))).toHaveCount(0);
});

test('setup wizard checks pass behind the proxy (HTTPS, hairpin DNS, forward-auth cookie, SMTP)', async () => {
	const out = dc('exec', '-T', 'idp', 'node', '--import', 'tsx', '/stack/checks.mts', gatewayIp());
	const checks = Object.fromEntries(
		(
			JSON.parse(out.trim().split('\n').pop()!) as { key: string; state: string; detail: string }[]
		).map((c) => [c.key, c])
	);
	for (const key of ['reach', 'https', 'hairpin', 'fa', 'email'])
		expect(checks[key], `${key}: ${checks[key]?.detail}`).toMatchObject({ state: 'ok' });
	expect(checks.fa.detail).toContain('.idp.localhost');
});
