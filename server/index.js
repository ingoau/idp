// Production entry: one Node process. Protocol paths (/oidc, /.well-known, /verify,
// /health, /metrics, /interaction/*/finish) are handled before SvelteKit's handler.
import http from 'node:http';
import process from 'node:process';

// The raw layer (src/lib/server/http.ts) puts the configured origin the request was made to in
// these internal headers; forwarded headers never decide the origin on their own.
process.env.PROTOCOL_HEADER = 'x-idp-proto';
process.env.HOST_HEADER = 'x-idp-host';
// A fixed ORIGIN would bypass that (and break next_url / previous_urls), so it's not used.
delete process.env.ORIGIN;
process.env.BODY_SIZE_LIMIT ??= '2M';
// The database, its journal and the master key are private to the user idp runs as.
process.umask(0o077);

let handler;
try {
	({ handler } = await import('../build/handler.js'));
} catch (e) {
	// Startup problems meant for people (say, an unwritable data dir) print without a stack.
	console.error(e?.friendly ? `\n${e.message}\n` : e);
	process.exit(1);
}

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';

const server = http.createServer(async (req, res) => {
	try {
		if (globalThis.__idpRaw && (await globalThis.__idpRaw(req, res))) return;
	} catch (e) {
		console.error(e);
		if (!res.headersSent) res.writeHead(500);
		res.end('Internal error');
		return;
	}
	handler(req, res, () => {
		res.writeHead(404);
		res.end('Not found');
	});
});

server.listen(port, host, () => {
	console.log(`· listening     :${port} (http, expects a reverse proxy in front)`);
});

// A stray rejected promise (say, SQLITE_BUSY in a background task) is logged, not fatal: one
// failed side job mustn't take sign-in down for everyone.
process.on('unhandledRejection', (reason) => {
	console.error('unhandled rejection (kept running):', reason);
});
// An uncaught exception leaves the process in an unknown state: log it and shut down cleanly,
// so the supervisor restarts us.
process.on('uncaughtException', (err) => {
	console.error('uncaught exception:', err);
	void shutdown(1);
});

let stopping;
function shutdown(code = 0) {
	stopping ??= (async () => {
		const force = setTimeout(() => process.exit(code || 1), 15_000);
		force.unref();
		// Open streams (live updates) get 5 seconds, then are cut so close() can finish.
		const cut = setTimeout(() => server.closeAllConnections?.(), 5_000);
		cut.unref();
		await new Promise((resolve) => {
			server.close(() => resolve(undefined));
			server.closeIdleConnections?.();
		});
		clearTimeout(cut);
		try {
			await globalThis.__idp?.stop();
		} catch (e) {
			console.error('shutdown failed:', e);
			code ||= 1;
		}
		process.exit(code);
	})();
	return stopping;
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => void shutdown(0));
