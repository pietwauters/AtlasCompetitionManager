#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# generate-tls-cert.sh — the deployment's CA, when there is none yet, and a certificate for
# openpiste.local, for the broker and the CMS's own HTTPS. A name and not an IP address, so
# it stays valid whatever address a venue hands out.
#
#   TLS_DIR=<folder> [CA_DIR=<folder>] generate-tls-cert.sh [--rotate-ca]
#
# --rotate-ca starts a new CA: every device then has to be paired and trusted again.
#
# Defaulting to reuse, not rotation: every device that installs the CA root
# has to redo that one-time OS-level install/trust dance (no way to script
# around it — see docs/e-scoresheet-standalone-design.md §4.4) whenever the
# root changes. Rotating on every competition means paying that cost every
# single event, for every device, which is real friction on a competition
# day — not just a one-off. Reuse the same root across as many competitions
# as this installation runs; rotate deliberately (suspected key compromise,
# a new season, handing the installation to someone else) via --rotate-ca.
#
# Output (in TLS_DIR; the CA in CA_DIR, by default the same folder):
#   ca.key, ca.crt          — the root CA. ca.crt is what gets installed/trusted
#                             on a paired device; ca.key never leaves this machine.
#   server.key, server.crt  — the server certificate, signed by the CA.

set -euo pipefail

TLS_DIR="${TLS_DIR:?which folder?}"
CA_DIR="${CA_DIR:-$TLS_DIR}"
mkdir -p "$TLS_DIR"

DAYS_CA=825
DAYS_LEAF=825

if [[ "${1:-}" != "--rotate-ca" && -f "$CA_DIR/ca.key" && -f "$CA_DIR/ca.crt" ]]; then
  echo "Reusing existing CA at $CA_DIR/ca.{key,crt} (use --rotate-ca to start fresh)"
else
  echo "Generating a fresh local CA..."
  openssl req -x509 -new -nodes \
    -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -keyout "$CA_DIR/ca.key" -out "$CA_DIR/ca.crt" \
    -days "$DAYS_CA" \
    -subj "/O=OpenPiste/CN=OpenPiste Local CA" \
    -addext "basicConstraints=critical,CA:true" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  chmod 600 "$CA_DIR/ca.key"
fi

echo "Issuing server certificate for openpiste.local..."
openssl req -new -nodes \
  -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
  -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.csr" \
  -subj "/O=OpenPiste/CN=openpiste.local"

cat > "$TLS_DIR/server.ext" <<EOF
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:openpiste.local,DNS:localhost,IP:127.0.0.1
EOF

openssl x509 -req \
  -in "$TLS_DIR/server.csr" \
  -CA "$CA_DIR/ca.crt" -CAkey "$CA_DIR/ca.key" -CAcreateserial \
  -out "$TLS_DIR/server.crt" -days "$DAYS_LEAF" \
  -extfile "$TLS_DIR/server.ext"

rm -f "$TLS_DIR/server.csr" "$TLS_DIR/server.ext"
chmod 600 "$TLS_DIR/server.key"

echo ""
echo "Done. Files in $TLS_DIR:"
ls "$TLS_DIR"
echo ""
echo "To trust this CA on a device, install $CA_DIR/ca.crt there."
echo "The broker needs the new certificate too: install-broker-cert.sh."
