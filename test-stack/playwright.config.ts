import { defineConfig, devices } from '@playwright/test';

// Runs against the Compose stack (./up.sh first). Chrome resolves *.idp.localhost to loopback,
// where Caddy listens on 18443 with its internal CA (hence ignoreHTTPSErrors).
export default defineConfig({
	testDir: 'tests',
	testMatch: '**/*.spec.ts',
	outputDir: 'test-results',
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	reporter: process.env.CI
		? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
		: 'list',
	use: {
		...devices['Desktop Chrome'],
		baseURL: 'https://id.idp.localhost:18443',
		ignoreHTTPSErrors: true,
		trace: 'retain-on-failure'
	}
});
