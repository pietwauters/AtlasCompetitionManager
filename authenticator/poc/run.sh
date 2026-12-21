#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# Proof of concept for in-process signing (authenticator plan, step 2).
# Installs @peculiar/x509 in a throwaway folder (not in Atlas's package.json),
# runs both scenarios and checks the results with openssl and a temporary
# Mosquitto on localhost ports 18883/18884. Touches nothing in data/.
# Needs: node >= 20.19, npm, openssl, mosquitto, mosquitto_pub.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
npm install --prefix "$TMP/deps" --no-audit --no-fund --silent @peculiar/x509@3.1.0 reflect-metadata >/dev/null || exit 1
LIB="$TMP/deps/node_modules/@peculiar/x509"
R=0
for m in A B; do
  echo "=== Scenario $m ==="
  port=$([ $m = A ] && echo 18883 || echo 18884)
  node "$HERE/poc.js" "$LIB" "$TMP/work-$m" $m && bash "$HERE/check.sh" "$TMP/work-$m" $port || R=1
done
[ $R -eq 0 ] && echo "ALL PASSED" || echo "SOME CHECKS FAILED"
exit $R
