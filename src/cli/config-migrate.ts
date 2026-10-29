// `idp config migrate`: rewrite config files written for an older schema version, in place.
import fs from 'node:fs';
import { listConfigFiles } from '../lib/server/config/load.ts';
import {
	migrateText,
	type FileMigration,
	type MigrationStep
} from '../lib/server/config/migrate.ts';

export {
	CURRENT_VERSION,
	STEPS,
	migrateText,
	versionOf,
	type FileMigration,
	type MigrationStep
} from '../lib/server/config/migrate.ts';

export function migrateDir(
	dir: string,
	opts: { dryRun?: boolean; current?: number; steps?: MigrationStep[] } = {}
): FileMigration[] {
	const out: FileMigration[] = [];
	for (const abs of listConfigFiles(dir)) {
		const text = fs.readFileSync(abs, 'utf8');
		const r = migrateText(text, opts);
		if (!r) continue;
		out.push({ file: abs, ...r });
		if (!opts.dryRun && !r.error && r.after !== r.before) {
			const tmp = `${abs}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, r.after);
			fs.renameSync(tmp, abs);
		}
	}
	return out;
}
