import client from 'prom-client';
import type { Runtime } from './runtime.ts';

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'idp_' });

const requests = new client.Histogram({
	name: 'idp_http_request_duration_seconds',
	help: 'HTTP request duration',
	labelNames: ['route', 'status'],
	buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
	registers: [registry]
});
export const signins = new client.Counter({
	name: 'idp_signins_total',
	help: 'Completed sign-ins by method',
	labelNames: ['method', 'result'],
	registers: [registry]
});
export const verifies = new client.Counter({
	name: 'idp_forward_auth_total',
	help: 'Forward-auth decisions',
	labelNames: ['result'],
	registers: [registry]
});
const users = new client.Gauge({ name: 'idp_users', help: 'Accounts', registers: [registry] });
const sessions = new client.Gauge({
	name: 'idp_active_sessions',
	help: 'Active sessions',
	registers: [registry]
});
const configOk = new client.Gauge({
	name: 'idp_config_ok',
	help: '1 when the latest config change applied',
	registers: [registry]
});

function route(path: string): string {
	if (path.startsWith('/oidc/')) return path.split('/').slice(0, 3).join('/');
	if (path.startsWith('/interaction/')) return '/interaction';
	if (path.startsWith('/verify')) return '/verify';
	if (path.startsWith('/admin')) return '/admin';
	if (path.startsWith('/api/')) return path.split('/').slice(0, 3).join('/');
	if (path.startsWith('/_app/')) return '/_app';
	return path.split('/').slice(0, 2).join('/') || '/';
}

export function observeRequest(path: string, status: number, ms: number) {
	requests.observe({ route: route(path), status: String(status) }, ms / 1000);
}

export async function metricsText(rt: Runtime): Promise<string> {
	const now = Date.now();
	users.set(
		Number(
			(
				await rt.db
					.selectFrom('users')
					.select(rt.db.fn.countAll<number>().as('n'))
					.executeTakeFirst()
			)?.n ?? 0
		)
	);
	sessions.set(
		Number(
			(
				await rt.db
					.selectFrom('sessions')
					.select(rt.db.fn.countAll<number>().as('n'))
					.where('revoked_at', 'is', null)
					.where('expires_at', '>', now)
					.executeTakeFirst()
			)?.n ?? 0
		)
	);
	configOk.set(rt.configs.latest?.ok === false ? 0 : 1);
	return registry.metrics();
}
