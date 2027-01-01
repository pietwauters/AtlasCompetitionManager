#!/usr/bin/env bash
# provision-broker.sh [--yes] — installs Mosquitto and chrony (the time server for the
# scoring devices) on this machine. Asks first; --yes answers both questions.
set -euo pipefail
exec bash "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/node_modules/openpiste-authenticator/scripts/provision-broker.sh" "$@"
