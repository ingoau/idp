#!/usr/bin/env bash
# Run the Playwright suite against the running stack (./up.sh first). Extra args go to Playwright,
# e.g. ./run-tests.sh grafana  or  ./run-tests.sh --headed
set -euo pipefail
cd "$(dirname "$0")/.."
exec npx playwright test -c test-stack/playwright.config.ts "$@"
