#!/usr/bin/env bash
# install-broker-cert.sh — installs ca.crt, server.crt and server.key from data/tls in this
# machine's Mosquitto (ports 8883 and 9002). With the broker on another machine: copy those
# three files to data/tls there and run it there.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TLS_DIR="$DIR/data/tls" bash "$DIR/node_modules/openpiste-authenticator/scripts/install-broker-cert.sh"
rm -f "$DIR/data/tls/only-for-https" # made by install.sh
