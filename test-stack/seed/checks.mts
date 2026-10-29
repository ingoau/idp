// Runs the setup wizard's plumbing checks from inside the idp container (as the wizard would).
//   docker compose exec -T idp node --import tsx /stack/checks.mts <browser ip>
import { startRuntime } from '/app/src/lib/server/runtime.ts';
import { optionsFromEnv } from '/app/src/lib/server/entry.ts';
import { runChecks } from '/app/src/lib/server/services/checks.ts';

const rt = await startRuntime({ ...optionsFromEnv(), services: false, watch: false });
const checks = await runChecks(rt, {
	origin: rt.config.url,
	ip: process.argv[2] ?? '172.16.0.1',
	untrustedForward: false,
	browserNow: Date.now()
});
console.log(JSON.stringify(checks));
await rt.stop();
