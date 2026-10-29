// Polled by the wizard while it waits for a config file to show up.
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { configuredUrl, wizardAccess } from '#lib/server/web/wizard.ts';

export const GET: RequestHandler = async (event) => {
	const { rt } = event.locals;
	const access = await wizardAccess(rt, event);
	if (access.kind !== 'wizard') error(403, 'Open the setup link first');
	const c = rt.config;
	const latest = rt.configs.latest;
	return json(
		{
			urlSet: !!configuredUrl(rt),
			url: c.url,
			files: c.fileCount,
			clients: [...c.clients.values()].map((cl) => ({
				key: cl.key,
				id: cl.id,
				name: cl.name,
				url: cl.url ?? null
			})),
			problems:
				latest && !latest.ok
					? latest.problems
							.filter((p) => p.severity === 'error')
							.map((p) => `${p.file ?? ''}${p.line ? `:${p.line}` : ''} ${p.message}`.trim())
					: []
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};
