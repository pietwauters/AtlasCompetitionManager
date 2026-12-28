#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# push-tier-a-crl.sh [folder] — installs ca.crl from the authenticator's data in Mosquitto,
# and makes listener 8883 require a valid certificate.
#
# Apart from everything else, so that passwordless sudo can be given to just this. It only
# reads the CRL: the authenticator writes that itself first (Provisioning.refreshCrl), under
# its own user, so that none of its files ever belongs to root.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "$DIR" == /opt/openpiste-authenticator ]]; then
  # The service's copy: a fixed path, whatever the arguments, because this script has a
  # passwordless sudo grant.
  TLS_DIR=/var/lib/openpiste-authenticator/tls
else
  TLS_DIR="${1:?usage: push-tier-a-crl.sh <folder with ca.crl>}"
fi
MOSQ_CONF="/etc/mosquitto/mosquitto.conf"
MOSQ_CERTS="/etc/mosquitto/certs"

if [[ -L "$TLS_DIR/ca.crl" || ! -f "$TLS_DIR/ca.crl" ]]; then
  echo "Missing $TLS_DIR/ca.crl: the authenticator has to write it first." >&2
  exit 1
fi

echo "Pushing CRL to $MOSQ_CERTS (needs sudo)..."
sudo install -o root -g mosquitto -m 640 "$TLS_DIR/ca.crl" "$MOSQ_CERTS/ca.crl"

# Listener 8883 needs require_certificate, use_identity_as_username and crlfile.
# mosquitto.conf is root:root 644 — readable directly, but writing needs sudo. Edit a
# user-writable copy, then push it back into place.
TMP_CONF=$(mktemp)
cp "$MOSQ_CONF" "$TMP_CONF"

python3 - "$TMP_CONF" "$MOSQ_CERTS/ca.crl" <<'PYEOF'
import sys

conf_path, crl_path = sys.argv[1], sys.argv[2]
with open(conf_path) as f:
    lines = f.readlines()

KEYS = ("require_certificate", "use_identity_as_username", "crlfile")

def replacement(key):
    if key == "require_certificate":
        return "require_certificate true\n"
    if key == "use_identity_as_username":
        return "use_identity_as_username true\n"
    return f"crlfile {crl_path}\n"

out = []
in_8883 = False
touched = {k: False for k in KEYS}

def flush_missing():
    for key, present in touched.items():
        if not present:
            out.append(replacement(key))

for line in lines:
    stripped = line.strip()

    if stripped.startswith("listener "):
        if in_8883:
            flush_missing()
        in_8883 = (stripped == "listener 8883")
        touched = {k: False for k in KEYS}
        out.append(line)
        continue

    matched_key = next((k for k in KEYS if in_8883 and stripped.startswith(k)), None)
    if matched_key:
        out.append(replacement(matched_key))
        touched[matched_key] = True
        continue

    out.append(line)

if in_8883:
    flush_missing()

with open(conf_path, "w") as f:
    f.writelines(out)

PYEOF

# Mosquitto reads a listener's settings only when it starts, but the CRL also on a reload
# (tested with 2.0.18), and a reload doesn't disconnect any piste. So: restart only when
# the settings changed, which is normally only the first time.
if cmp -s "$TMP_CONF" "$MOSQ_CONF"; then
  rm -f "$TMP_CONF"
  if systemctl is-active --quiet mosquitto; then
    echo "Reloading mosquitto (connections stay up)..."
    sudo systemctl reload mosquitto
  else
    echo "Mosquitto is not running: it reads the new CRL when it starts."
  fi
else
  echo "Listener 8883's settings changed: backing up $MOSQ_CONF and restarting mosquitto..."
  sudo cp -a "$MOSQ_CONF" "$MOSQ_CONF.bak-tier-a-$(date +%Y%m%d%H%M%S)"
  sudo install -o root -g root -m 644 "$TMP_CONF" "$MOSQ_CONF"
  rm -f "$TMP_CONF"
  sudo systemctl restart mosquitto
fi

echo ""
echo "Done. Verify with:"
echo "  sudo grep -A7 'listener 8883' $MOSQ_CONF"
