#!/usr/bin/env bash
# For the tests: what scripts/push-tier-a-crl.sh does, for the test's own broker.
set -euo pipefail
cp "$AUTHENTICATOR_DATA_DIR/tls/ca.crl" "$AUTHENTICATOR_DEPLOYED_CRL"
kill -HUP "$(cat "$TEST_BROKER_PID")"
