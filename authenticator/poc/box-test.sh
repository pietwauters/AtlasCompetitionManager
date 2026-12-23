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
#   box-test.sh ca-test [minutes]   replace the broker for a while by a test broker with
#                                   a CA made by the library, and answer one request
#                                   from it; Ctrl-C puts the real broker back
#
# MOSQ_CERTS, RESTART_CMD, STOP_CMD and START_CMD are for testing it elsewhere only.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MOSQ_CERTS="${MOSQ_CERTS:-/etc/mosquitto/certs}"
RESTART_CMD="${RESTART_CMD:-sudo systemctl restart mosquitto}"
STOP_CMD="${STOP_CMD:-sudo systemctl stop mosquitto}"
START_CMD="${START_CMD:-sudo systemctl start mosquitto}"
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
  ca-test)
    deps
    DIR="$DEPS/ca-test"; rm -rf "$DIR"
    node "$HERE/box-test.js" "$LIB" ca-make "$DIR"
    openssl verify -CAfile "$DIR/ca.crt" "$DIR/server.crt"
    cat > "$DIR/mosquitto.conf" <<CONF
# Test broker of box-test.sh ca-test: no access rules, it only tests TLS.
per_listener_settings false
persistence false
allow_anonymous true
log_dest file $DIR/mosquitto.log
connection_messages true
listener 1883
listener 8883
cafile $DIR/ca.crt
certfile $DIR/server.crt
keyfile $DIR/server.key
require_certificate true
use_identity_as_username true
CONF
    echo "Stopping the real broker for the test (every client disconnects)..."
    $STOP_CMD
    TEST_PID="" KEEP_PID=""
    # Keep sudo's password cached for the whole test, so that starting the real broker
    # at the end never waits for a password (seen 2026-12-23: the test ran past sudo's
    # 15 minutes and the broker stayed stopped).
    if [[ "$START_CMD" == sudo* ]]; then
      ( while sudo -n -v 2>/dev/null; do sleep 60; done ) & KEEP_PID=$!
    fi
    restore() {
      trap '' INT TERM # a second Ctrl-C must not break off the restart
      trap - EXIT
      set +e
      [[ -n "$KEEP_PID" ]] && kill "$KEEP_PID" 2>/dev/null
      [[ -n "$TEST_PID" ]] && kill "$TEST_PID" 2>/dev/null
      wait 2>/dev/null
      echo; echo "Test broker log, connections with a certificate:"
      grep -a "u'" "$DIR/mosquitto.log" 2>/dev/null | tail -5 || echo "  (none)"
      echo "Starting the real broker again..."
      if $START_CMD; then
        echo "Real broker running again."
      else
        echo "*** The real broker could NOT be started. Run:  sudo systemctl start mosquitto ***"
      fi
      exit 0
    }
    trap restore EXIT INT TERM
    for _ in $(seq 20); do ss -ltn | grep -qE ':(1883|8883) ' || break; sleep .5; done
    mosquitto -c "$DIR/mosquitto.conf" & TEST_PID=$!
    for _ in $(seq 20); do grep -q 'listen socket on port 8883' "$DIR/mosquitto.log" 2>/dev/null && break; sleep .25; done
    grep -q 'listen socket on port 8883' "$DIR/mosquitto.log" || { echo "Test broker did not start:"; tail -5 "$DIR/mosquitto.log"; exit 1; }
    echo "Test broker running. If the box holds a certificate, reset it now (Forget credentials)."
    node "$HERE/box-test.js" "$LIB" ca-serve "$DIR" "${2:-20}" || true
    ;;
  *) sed -n '5,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
