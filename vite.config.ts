import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { isRunnableDevEnvironment, type Plugin } from 'vite';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';

/**
 * In development the same protocol layer as production (oidc-provider, /verify, /health)
 * is mounted in front of SvelteKit, loaded through SvelteKit's own SSR module runner so
 * both share one runtime.
 */
function idpDev(): Plugin {
	return {
		name: 'idp-dev',
		configureServer(server) {
			server.middlewares.use(async (req, res, next) => {
				try {
					const env = server.environments.ssr;
					if (!isRunnableDevEnvironment(env)) return next();
					const entry = await env.runner.import<typeof import('./src/lib/server/entry.ts')>(
						'/src/lib/server/entry.ts'
					);
					if (await entry.raw(req, res)) return;
				} catch (e) {
					server.config.logger.error(String((e as Error)?.stack ?? e));
				}
				next();
			});
		}
	};
}

export default defineConfig({
	plugins: [
		idpDev(),
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter({ precompress: true }),
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:', 'blob:'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'frame-ancestors': ['none'],
					'base-uri': ['self'],
					'object-src': ['none']
				}
			}
		})
	],
	server: { port: 5173, strictPort: true, host: true, allowedHosts: true },
	ssr: { external: ['better-sqlite3', '@node-rs/argon2', 'oidc-provider'] },
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
