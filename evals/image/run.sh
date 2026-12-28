#!/usr/bin/env bash
# Runs the shop's end-to-end tests once, as a CI job would, and leaves in /work/out:
#   playwright-report/   the HTML report
#   failed.log           everything the job printed
#   exit-code            Playwright's exit code (absent if the run never got that far)
#
# What a case changes about the machine comes in as environment variables:
#   DATABASE=stopped        Postgres goes down before the tests start
#   CARRIER_FAIL_RATE=0.4   that share of the carrier's answers are 503
set -euo pipefail
mkdir -p /work/out
cd /work/shop
exec > >(tee /work/out/failed.log) 2>&1

service postgresql start
node /opt/runner/carrier.ts &
npm run db:setup
if [ "${DATABASE:-up}" = stopped ]; then
	service postgresql stop >/dev/null
fi

code=0
CI=1 npx playwright test || code=$?
if [ -d playwright-report ]; then cp -R playwright-report /work/out/; fi
echo "$code" >/work/out/exit-code
