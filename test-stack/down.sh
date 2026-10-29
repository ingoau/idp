#!/usr/bin/env bash
# Stop the test stack and remove everything it created: containers, volumes, network, state.
# --images also removes the images it built (idp, ldap tools).
set -euo pipefail
cd "$(dirname "$0")"
rmi=()
[[ "${1:-}" == --images ]] && rmi=(--rmi local)
touch .state/secrets.env 2>/dev/null || { mkdir -p .state && touch .state/secrets.env; }
docker compose --profile apps --profile tools down -v --remove-orphans "${rmi[@]}"
if [[ ${#rmi[@]} -gt 0 ]]; then
	docker image rm idp-test-stack/idp:local idp-test-stack/ldap-tools:local 2>/dev/null || true
fi
rm -rf .state
