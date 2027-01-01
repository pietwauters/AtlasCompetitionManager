#!/usr/bin/env bash
# generate-tls-cert.sh [--rotate-ca] — for an authenticator that is part of Atlas: the CA in
# data/tls, when there is none yet, and the certificate for the broker and Atlas's HTTPS.
# --rotate-ca starts a new CA: every device then has to be paired and trusted again.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# As a service it has the CA. A second one made here would cost every device its trust.
if [[ -x /usr/local/sbin/openpiste-authenticator ]]; then
  echo "The authenticator service holds the CA. For a new server certificate run:" >&2
  echo "  sudo openpiste-authenticator server-cert" >&2
  exit 1
fi
TLS_DIR="$DIR/data/tls" bash "$DIR/node_modules/openpiste-authenticator/scripts/generate-tls-cert.sh" "$@"
echo "Restart Atlas to use it. Installing the CA on a device: http://openpiste.local:3001/install-cert.html"
