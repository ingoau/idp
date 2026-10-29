#!/usr/bin/env bash
# Start the test stack in order: proxy → idp (seeded) → apps wired with idp's derived client secrets.
set -euo pipefail
cd "$(dirname "$0")"
dc() { docker compose "$@"; }
PORT=18443
ok() { curl -sfk -o /dev/null --resolve "$1:$PORT:127.0.0.1" "https://$1:$PORT$2"; }
wait_for() { # wait_for <what> <cmd…>
	local what=$1 i; shift
	for i in $(seq 1 120); do "$@" && return 0; sleep 1; done
	echo "✗ timed out waiting for $what" >&2
	dc ps >&2; dc logs --tail 50 >&2
	exit 1
}

mkdir -p .state
touch .state/secrets.env

echo "→ proxy, mail, whoami"
dc up -d caddy mailpit whoami
wait_for "Caddy's CA" dc exec -T caddy test -s /data/caddy/pki/authorities/local/root.crt
dc exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > .state/ca.crt.new
mv .state/ca.crt.new .state/ca.crt

echo "→ idp (production image)"
dc up -d --build idp
wait_for "idp" ok id.idp.localhost /health
dc exec -T idp node --import tsx /stack/seed.mts

secret() { dc exec -T idp idp secret show "$1" | awk '$1 == "client_secret" { print $2 }'; }
GRAFANA=$(secret grafana)
FORGEJO=$(secret forgejo)
BCL=$(secret bcl)
cat > .state/secrets.env <<ENV
GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET=$GRAFANA
BCL_CLIENT_SECRET=$BCL
ENV

echo "→ apps"
dc --profile apps up -d grafana forgejo bcl
dc --profile tools build -q ldap
wait_for "Forgejo" ok git.idp.localhost /api/healthz
if ! dc exec -T -u git forgejo forgejo admin auth list | grep -qw idp; then
	dc exec -T -u git forgejo forgejo admin auth add-oauth --name idp --provider openidConnect \
		--key forgejo --secret "$FORGEJO" --scopes openid --scopes profile --scopes email \
		--auto-discover-url "https://id.idp.localhost:$PORT/.well-known/openid-configuration"
fi
wait_for "Grafana" ok grafana.idp.localhost /api/health
wait_for "bcl" ok bcl.idp.localhost /events
echo "✓ stack is up: https://id.idp.localhost:$PORT (Chrome resolves *.localhost to this machine)"
