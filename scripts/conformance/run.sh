#!/usr/bin/env bash
# Run the OpenID Foundation conformance suite against a throwaway idp.
#   scripts/conformance/run.sh [plan...]     (default: Basic OP, config, RP-initiated and back-channel logout)
#   KEEP=1 to leave everything running afterwards; scripts/conformance/run.sh down to clean up.
# Needs Docker, uv (for the suite's Python runner), the repo's node_modules, and free ports
# 127.0.0.1:8443 (the suite; its hostname localhost.emobix.co.uk is 127.0.0.1) and 172.17.0.1:5190.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="${WORK:-/tmp/idp-conf}"
SUITE="${SUITE:-/tmp/idp-conformance}"
PORT="${IDP_PORT:-5190}"
BIND="${IDP_BIND:-172.17.0.1}"   # docker0: reachable from the Caddy container, not from outside
export IDP_UPSTREAM="$BIND:$PORT"
compose() { docker compose -f "$HERE/compose.yaml" "$@"; }
idp_pid() { ss -ltnpH "sport = :$PORT" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2; }

if [[ "${1:-}" == down ]]; then
	compose down -v --remove-orphans
	pid=$(idp_pid); [[ -n "$pid" ]] && kill "$pid" || true
	exit 0
fi

PLANS=("$@")
if [[ ${#PLANS[@]} -eq 0 ]]; then
	PLANS=(
		"oidcc-basic-certification-test-plan[server_metadata=discovery][client_registration=static_client]"
		"oidcc-config-certification-test-plan"
		"oidcc-rp-initiated-logout-certification-test-plan[response_type=code][client_registration=static_client]"
		"oidcc-backchannel-rp-initiated-logout-certification-test-plan[response_type=code][client_registration=static_client]"
	)
fi

[[ -d "$SUITE" ]] || git clone --depth 1 https://gitlab.com/openid/conformance-suite.git "$SUITE"

# A fresh idp: config from this directory, empty data dir, one user.
env_idp=(IDP_CONFIG_DIR="$WORK/config.d" IDP_DATA_DIR="$WORK/data" IDP_DEV_URL=https://idp.conf.test)
if [[ -z "$(idp_pid)" ]]; then
	rm -rf "$WORK" && mkdir -p "$WORK/data" && cp -r "$HERE/config.d" "$WORK/config.d"
	(cd "$REPO" && env "${env_idp[@]}" npx tsx scripts/conformance/seed-user.ts)
	(cd "$REPO" && env "${env_idp[@]}" NODE_TLS_REJECT_UNAUTHORIZED=0 \
		setsid nohup npx vite dev --bypass-lock --config scripts/conformance/vite.config.ts --host "$BIND" --port "$PORT" --strictPort > "$WORK/vite.log" 2>&1 < /dev/null &)
	for _ in $(seq 60); do curl -sf -o /dev/null "http://$BIND:$PORT/health" && break; sleep 1; done
fi
secret() { (cd "$REPO" && env "${env_idp[@]}" npx tsx src/cli/idp.ts secret show "$1" | awk '/client_secret/ {print $2}'); }
fill() { sed -e "s/conformance-1/$1/" -e "s/{SECRET1}/$(secret "${2:-$1}")/" -e "s/{SECRET2}/$(secret conformance2)/" -e "s/{SECRET_POST}/$(secret conformance-post)/" \
	-e "s/{USER}/conformance/" -e "s/{PASSWORD}/correct horse battery/" "$HERE/suite-config.template.json"; }
fill conformance-1 conformance > "$WORK/suite-config.json"
fill conformance-bc > "$WORK/suite-config-backchannel.json"

compose up -d
for _ in $(seq 90); do curl -skf -o /dev/null https://localhost.emobix.co.uk:8443/api/runner/available && break; sleep 2; done

args=()
for p in "${PLANS[@]}"; do
	if [[ "$p" == *backchannel* ]]; then args+=("$p" "$WORK/suite-config-backchannel.json"); else args+=("$p" "$WORK/suite-config.json"); fi
done
mkdir -p "$WORK/results"
cd "$SUITE"
CONFORMANCE_SERVER=https://localhost.emobix.co.uk:8443/ CONFORMANCE_DEV_MODE=1 \
	uv run --quiet --with httpx --with pyparsing python scripts/run-test-plan.py --export-dir "$WORK/results" --verbose \
		--expected-failures-file "$HERE/expected-failures.json" --expected-skips-file "$HERE/expected-skips.json" "${args[@]}" || status=$?

[[ -n "${KEEP:-}" ]] || "$HERE/run.sh" down
exit "${status:-0}"
