#!/usr/bin/env bash
# authenticator-missing.sh [--explain] — succeeds when the authenticator should be a service on
# this machine, because the broker is here, and isn't. --explain also says what to do.
# Shared by install.sh and update.sh.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ ! -x /usr/local/sbin/openpiste-authenticator ]] || exit 1
[[ -d /run/systemd/system ]] || exit 1
[[ -f /etc/mosquitto/mosquitto.conf ]] || exit 1
# Somebody's own choice, or after install-authenticator-service.sh --revert.
if grep -qsE '^AUTHENTICATOR=embedded' "$DIR/.env"; then exit 1; fi

if [[ "${1:-}" == --explain ]]; then
  echo ""
  echo "!! The authenticator is not installed on this machine. Anybody on the network can"
  echo "   send scores. To change that, not during a competition (Atlas and the broker stop for a"
  echo "   moment; paired devices keep their certificates):"
  echo "     sudo bash scripts/install-authenticator-service.sh"
  echo "     sudo openpiste-authenticator password"
  echo "   Then pair the devices, and let only those in:"
  echo "     sudo openpiste-authenticator access paired-only"
fi
