#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# Real-box test for in-process signing (authenticator plan, step 2). Run on the Pi,
# from anywhere; see README.md "Real-box test" for the whole session.
#
#   box-test.sh serve [minutes]     answer one box's request in Atlas's place
#                                   (Atlas must be stopped: pm2 stop atlas)
#   box-test.sh server-cert         install a broker certificate made by the library
#                                   (keeps a copy of the current one; restarts Mosquitto)
#   box-test.sh restore-server-cert put the broker's previous certificate back
#
# MOSQ_CERTS and RESTART_CMD are for testing it elsewhere only.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MOSQ_CERTS="${MOSQ_CERTS:-/etc/mosquitto/certs}"
RESTART_CMD="${RESTART_CMD:-sudo systemctl restart mosquitto}"
BACKUP_SUFFIX=".before-box-test"
MODE="${1:-}"

deps() {
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)||(a===20&&b>=19)?0:1)' \
    || { echo "Needs Node >= 20.19 (this is $(node -v))." >&2; exit 1; }
  DEPS="${BOX_TEST_DEPS:-$HOME/.cache/atlas-box-test}"
  if [[ ! -d "$DEPS/node_modules/@peculiar/x509" ]]; then
    echo "Installing @peculiar/x509 3.1.0 into $DEPS (not into Atlas)..."
    npm install --prefix "$DEPS" --no-audit --no-fund --silent @peculiar/x509@3.1.0 reflect-metadata >/dev/null
  fi
  LIB="$DEPS/node_modules/@peculiar/x509"
}

case "$MODE" in
  serve)
    if command -v pm2 >/dev/null && [[ "$(pm2 pid atlas 2>/dev/null || true)" =~ ^[1-9][0-9]*$ ]]; then
      echo "Atlas is running. Stop it first (pm2 stop atlas), or both would answer the box." >&2
      exit 1
    fi
    deps
    node "$HERE/box-test.js" "$LIB" serve "${2:-15}"
    ;;
  server-cert)
    deps
    OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
    node "$HERE/box-test.js" "$LIB" server-cert "$OUT"
    openssl verify -CAfile "$HERE/../../data/tls/ca.crt" "$OUT/server.crt"
    if sudo test ! -e "$MOSQ_CERTS/server.crt$BACKUP_SUFFIX"; then
      sudo cp -a "$MOSQ_CERTS/server.crt" "$MOSQ_CERTS/server.crt$BACKUP_SUFFIX"
      sudo cp -a "$MOSQ_CERTS/server.key" "$MOSQ_CERTS/server.key$BACKUP_SUFFIX"
      echo "Kept the current certificate as server.{crt,key}$BACKUP_SUFFIX"
    fi
    OWNER="$(sudo stat -c %U:%G "$MOSQ_CERTS/server.key")"
    sudo install -o "${OWNER%:*}" -g "${OWNER#*:}" -m 644 "$OUT/server.crt" "$MOSQ_CERTS/server.crt"
    sudo install -o "${OWNER%:*}" -g "${OWNER#*:}" -m 640 "$OUT/server.key" "$MOSQ_CERTS/server.key"
    $RESTART_CMD
    echo "Installed and Mosquitto restarted. The box should reconnect within a minute."
    ;;
  restore-server-cert)
    sudo test -e "$MOSQ_CERTS/server.crt$BACKUP_SUFFIX" || { echo "No saved certificate to restore." >&2; exit 1; }
    sudo mv "$MOSQ_CERTS/server.crt$BACKUP_SUFFIX" "$MOSQ_CERTS/server.crt"
    sudo mv "$MOSQ_CERTS/server.key$BACKUP_SUFFIX" "$MOSQ_CERTS/server.key"
    $RESTART_CMD
    echo "Previous certificate restored and Mosquitto restarted."
    ;;
  *) sed -n '5,13p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
