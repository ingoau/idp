// A tiny OIDC relying party that records back-channel logout tokens. No dependencies.
//   GET  /login        start a sign-in at idp (client "bcl")
//   GET  /callback     finish it (code → tokens), remember sub + sid
//   POST /backchannel  idp's back-channel logout (logout_token), verified against the JWKS
//   GET  /events       what happened, as JSON (the tests poll this)
import http from 'node:http';
import crypto from 'node:crypto';

const { ISSUER, BASE_URL, BCL_CLIENT_SECRET } = process.env;
const CLIENT_ID = 'bcl';
const events = { logins: [], logouts: [] };
const pending = new Map();
let meta;

async function discovery() {
	meta ??= await (await fetch(`${ISSUER}/.well-known/openid-configuration`)).json();
	return meta;
}

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString());

async function verifyJwt(jwt) {
	const [h, p, s] = jwt.split('.');
	const header = b64json(h);
	const claims = b64json(p);
	const { jwks_uri } = await discovery();
	const { keys } = await (await fetch(jwks_uri)).json();
	const jwk = keys.find((k) => k.kid === header.kid) ?? keys[0];
	const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
	const data = Buffer.from(`${h}.${p}`);
	const sig = Buffer.from(s, 'base64url');
	const alg = header.alg;
	const hash =
		{
			RS256: 'sha256',
			PS256: 'sha256',
			ES256: 'sha256',
			ES384: 'sha384',
			RS384: 'sha384',
			RS512: 'sha512'
		}[alg] ?? null;
	const opts = alg.startsWith('ES')
		? { key, dsaEncoding: 'ieee-p1363' }
		: alg.startsWith('PS')
			? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }
			: key;
	const valid = crypto.verify(alg === 'EdDSA' ? null : hash, data, opts, sig);
	return { header, claims, valid };
}

function send(res, status, body, type = 'text/html') {
	res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
	res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readBody(req) {
	let s = '';
	for await (const c of req) s += c;
	return s;
}

http
	.createServer(async (req, res) => {
		const url = new URL(req.url, BASE_URL);
		try {
			if (url.pathname === '/login') {
				const m = await discovery();
				const state = crypto.randomBytes(12).toString('base64url');
				const nonce = crypto.randomBytes(12).toString('base64url');
				pending.set(state, nonce);
				const q = new URLSearchParams({
					client_id: CLIENT_ID,
					response_type: 'code',
					scope: 'openid profile',
					redirect_uri: `${BASE_URL}/callback`,
					state,
					nonce
				});
				res.writeHead(302, { location: `${m.authorization_endpoint}?${q}` });
				return res.end();
			}
			if (url.pathname === '/callback') {
				const state = url.searchParams.get('state');
				if (!pending.has(state)) return send(res, 400, 'unknown state');
				const nonce = pending.get(state);
				pending.delete(state);
				if (url.searchParams.get('error'))
					return send(res, 400, `error: ${url.searchParams.get('error')}`);
				const m = await discovery();
				const r = await fetch(m.token_endpoint, {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						authorization:
							'Basic ' + Buffer.from(`${CLIENT_ID}:${BCL_CLIENT_SECRET}`).toString('base64')
					},
					body: new URLSearchParams({
						grant_type: 'authorization_code',
						code: url.searchParams.get('code'),
						redirect_uri: `${BASE_URL}/callback`
					})
				});
				const tokens = await r.json();
				if (!r.ok) return send(res, 400, `token error: ${JSON.stringify(tokens)}`);
				const { claims, valid } = await verifyJwt(tokens.id_token);
				if (!valid || claims.nonce !== nonce || claims.iss !== m.issuer)
					return send(res, 400, 'bad id_token');
				events.logins.push({
					at: Date.now(),
					sub: claims.sub,
					sid: claims.sid,
					username: claims.preferred_username
				});
				return send(
					res,
					200,
					`<!doctype html><title>bcl</title><h1>Signed in as ${claims.preferred_username}</h1><p id="sid">${claims.sid}</p>`
				);
			}
			if (url.pathname === '/backchannel' && req.method === 'POST') {
				const token = new URLSearchParams(await readBody(req)).get('logout_token');
				if (!token) return send(res, 400, 'no logout_token');
				const m = await discovery();
				const { header, claims, valid } = await verifyJwt(token);
				const problems = [];
				if (!valid) problems.push('signature');
				if (claims.iss !== m.issuer) problems.push('iss');
				if (
					claims.aud !== CLIENT_ID &&
					!(Array.isArray(claims.aud) && claims.aud.includes(CLIENT_ID))
				)
					problems.push('aud');
				if (!claims.events?.['http://schemas.openid.net/event/backchannel-logout'])
					problems.push('events');
				if ('nonce' in claims) problems.push('nonce');
				if (header.typ && header.typ !== 'logout+jwt') problems.push('typ');
				events.logouts.push({
					at: Date.now(),
					sub: claims.sub,
					sid: claims.sid,
					typ: header.typ,
					problems
				});
				return send(res, problems.length ? 400 : 200, '');
			}
			if (url.pathname === '/events') return send(res, 200, events, 'application/json');
			if (url.pathname === '/')
				return send(res, 200, '<!doctype html><title>bcl</title><a href="/login">Sign in</a>');
			send(res, 404, 'not found');
		} catch (e) {
			console.error(e);
			send(res, 500, String(e));
		}
	})
	.listen(3000, () => console.log('bcl listening on :3000'));
