// Update check against GitHub releases: no identifying data, can be turned off.
import type { Runtime } from '../runtime.ts';

const REPO = process.env.IDP_UPDATE_REPO ?? 'idp-dev/idp';

export interface UpdateInfo {
	latest: string | null;
	checkedAt: number | null;
	url: string | null;
}

export function updateInfo(rt: Runtime): UpdateInfo {
	return rt.feature('updates', () => ({ latest: null, checkedAt: null, url: null }) as UpdateInfo);
}

export async function checkForUpdate(rt: Runtime) {
	if (!rt.config.ops.updateCheck) return;
	try {
		const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
			headers: { accept: 'application/vnd.github+json', 'user-agent': 'idp' },
			signal: AbortSignal.timeout(5000)
		});
		if (!res.ok) return;
		const j = (await res.json()) as { tag_name?: string; html_url?: string };
		const info = updateInfo(rt);
		info.latest = j.tag_name?.replace(/^v/, '') ?? null;
		info.url = j.html_url ?? null;
		info.checkedAt = Date.now();
	} catch {
		/* offline is fine */
	}
}

export function newerThan(a: string, b: string): boolean {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
	return false;
}

export function startUpdateCheck(rt: Runtime) {
	if (process.env.NODE_ENV !== 'production') return;
	void checkForUpdate(rt);
	const t = setInterval(() => void checkForUpdate(rt), 24 * 3600e3);
	t.unref();
	rt.hooks.stop.push(() => clearInterval(t));
}
