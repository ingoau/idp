// Production entry: one Node process. Protocol paths (/oidc, /.well-known, /verify,
// /health, /metrics, /interaction/*/finish) are handled before SvelteKit's handler.
import http from 'node:http';
import process from 'node:process';

process.env.PROTOCOL_HEADER ??= 'x-forwarded-proto';
process.env.HOST_HEADER ??= 'x-forwarded-host';
process.env.BODY_SIZE_LIMIT ??= '2M';

const { handler } = await import('../build/handler.js');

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

for (const sig of ['SIGTERM', 'SIGINT'])
	process.on(sig, async () => {
		server.close();
		await globalThis.__idp?.stop();
		process.exit(0);
	});
