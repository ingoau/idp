// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLinksValidator from 'starlight-links-validator';
import { fileURLToPath } from 'node:url';

// GitHub Pages serves a project site from /<repo>/. Override with SITE_URL / SITE_BASE
// (e.g. SITE_BASE=/ for a custom domain).
const site = process.env.SITE_URL ?? 'https://ingoau.github.io';
const base = (process.env.SITE_BASE ?? '/idp').replace(/\/$/, '') || '/';
const repo = 'https://github.com/ingoau/idp';

/** Markdown links written as "/guides/ldap/" get the base path, so pages work under /idp/. */
function remarkBaseLinks() {
	const prefix = base === '/' ? '' : base;
	const walk = (node) => {
		if ((node.type === 'link' || node.type === 'definition') && typeof node.url === 'string') {
			if (node.url.startsWith('/') && !node.url.startsWith('//') && !node.url.startsWith(prefix + '/')) {
				node.url = prefix + node.url;
			}
		}
		for (const child of node.children ?? []) walk(child);
	};
	return (tree) => walk(tree);
}

export default defineConfig({
	site,
	base,
	trailingSlash: 'ignore',
	markdown: { remarkPlugins: [remarkBaseLinks] },
	vite: {
		// App screenshots have one home, docs/screenshots (written by scripts/screenshots.mjs at the
		// repo root); the install guide also includes files from examples/.
		resolve: { alias: { '@screenshots': fileURLToPath(new URL('../docs/screenshots', import.meta.url)) } },
		server: { fs: { allow: ['..'] } }
	},
	integrations: [
		starlight({
			// Broken internal links (pages and #anchors) fail the build. The landing page's hero links
			// get the base path from the Hero override, not from remarkBaseLinks, so skip those.
			plugins: [
				starlightLinksValidator({
					exclude: ({ file, link }) => file.endsWith('/docs/index.mdx') && link.startsWith('/getting-started/')
				})
			],
			title: 'idp',
			description:
				'A self-hosted identity provider for homelabs and small communities: config as code, people in a passkey-first UI.',
			logo: { src: './src/assets/logo.svg', replacesTitle: false },
			favicon: '/favicon.svg',
			social: [{ icon: 'github', label: 'GitHub', href: repo }],
			editLink: { baseUrl: `${repo}/edit/main/site/` },
			lastUpdated: false,
			customCss: [
				'@fontsource-variable/lexend',
				'@fontsource/caveat/600.css',
				'@fontsource/caveat/700.css',
				'@fontsource-variable/jetbrains-mono',
				'./src/styles/theme.css'
			],
			components: {
				Head: './src/components/overrides/Head.astro',
				Hero: './src/components/overrides/Hero.astro',
				Footer: './src/components/overrides/Footer.astro',
				Banner: './src/components/overrides/Banner.astro'
			},
			expressiveCode: {
				themes: ['github-light', 'github-dark'],
				styleOverrides: {
					borderRadius: '12px',
					borderColor: 'var(--idp-border)',
					codeFontFamily: 'var(--idp-mono)',
					uiFontFamily: 'var(--idp-font)',
					codeBackground: 'var(--idp-card)',
					frames: {
						editorTabBarBackground: 'var(--idp-field)',
						editorActiveTabBackground: 'var(--idp-card)',
						editorActiveTabIndicatorTopColor: 'transparent',
						editorActiveTabIndicatorBottomColor: 'var(--idp-highlight)',
						terminalTitlebarBackground: 'var(--idp-field)',
						terminalBackground: 'var(--idp-card)',
						frameBoxShadowCssValue: 'none'
					}
				}
			},
			sidebar: [
				{
					label: 'Getting started',
					items: [
						{ label: 'Install with Docker Compose', slug: 'getting-started/install' },
						{ label: 'The first-run wizard', slug: 'getting-started/first-run' },
						{ label: 'Add your first app', slug: 'getting-started/first-app' },
						{ label: 'Back up /data', slug: 'getting-started/backups' },
						{ label: 'Upgrading', slug: 'getting-started/upgrading' }
					]
				},
				{
					label: 'Concepts',
					items: [
						{ label: 'Config as code', slug: 'concepts/config-as-code' },
						{ label: 'People, groups & permissions', slug: 'concepts/people-and-groups' },
						{ label: 'Security levels', slug: 'concepts/security-levels' },
						{ label: 'Sign-in methods', slug: 'concepts/sign-in-methods' },
						{ label: 'Sessions', slug: 'concepts/sessions' },
						{ label: 'Consent', slug: 'concepts/consent' }
					]
				},
				{
					label: 'Guides',
					items: [
						{
							label: 'Connecting apps',
							items: [
								{ label: 'Any OIDC app', slug: 'guides/apps/oidc' },
								{ label: 'Grafana', slug: 'guides/apps/grafana' },
								{ label: 'Forgejo & Gitea', slug: 'guides/apps/forgejo' },
								{ label: 'Immich', slug: 'guides/apps/immich' },
								{ label: 'Jellyfin (LDAP)', slug: 'guides/apps/jellyfin' },
								{ label: 'Home Assistant', slug: 'guides/apps/home-assistant' },
								{ label: 'Proxmox VE', slug: 'guides/apps/proxmox' },
								{ label: 'Vaultwarden', slug: 'guides/apps/vaultwarden' }
							]
						},
						{ label: 'Forward auth', slug: 'guides/forward-auth' },
						{ label: 'LDAP', slug: 'guides/ldap' },
						{ label: 'Upstream sign-in', slug: 'guides/upstreams' },
						{ label: 'Email', slug: 'guides/email' },
						{ label: 'Webhooks', slug: 'guides/webhooks' },
						{ label: 'Importing people', slug: 'guides/importing' },
						{ label: 'Moving to a new domain', slug: 'guides/domain-migration' },
						{ label: 'Branding & custom CSS', slug: 'guides/branding' }
					]
				},
				{
					label: 'Reference',
					items: [
						{ label: 'Configuration', slug: 'reference/configuration' },
						{ label: 'CLI', slug: 'reference/cli' },
						{ label: 'HTTP endpoints', slug: 'reference/http' },
						{ label: 'Environment variables', slug: 'reference/environment' },
						{ label: 'Security & threat model', slug: 'reference/security' },
						{ label: 'Troubleshooting', slug: 'reference/troubleshooting' }
					]
				},
				{ label: 'Contributing', slug: 'contributing' }
			]
		})
	]
});
