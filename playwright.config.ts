import { defineConfig } from '@playwright/test';

// Runs against the dev server (seeded dev data). `pnpm seed` once, then `pnpm test:e2e`.
export default defineConfig({
	webServer: { command: 'pnpm dev', port: 5173, reuseExistingServer: true, timeout: 60_000 },
	use: { baseURL: 'http://localhost:5173' },
	testDir: 'tests/e2e',
	testMatch: '**/*.e2e.ts',
	workers: 1
});
