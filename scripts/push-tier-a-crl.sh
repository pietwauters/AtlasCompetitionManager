#!/usr/bin/env bash
# push-tier-a-crl.sh — installs data/tls/ca.crl in the broker, for an authenticator that is
# part of Atlas. Kept in this place because it is in the operator's sudo rule:
#   <app-user> ALL=(root) NOPASSWD: <path-to>/scripts/push-tier-a-crl.sh
# It takes no arguments, on purpose.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec bash "$DIR/node_modules/openpiste-authenticator/scripts/push-tier-a-crl.sh" "$DIR/data/tls"
