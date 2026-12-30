#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# push-broker-files.sh <folder> — installs the acl.conf and passwd that the authenticator
# wrote (broker/mosquitto.js) into Mosquitto and reloads it (SIGHUP, which
# does not drop connections). Needs root; asks through sudo when run as another user.
set -euo pipefail

SRC="${1:?usage: push-broker-files.sh <folder>}"
PASSWD_FILE="/etc/mosquitto/passwd"
ACL_FILE="/etc/mosquitto/acl.conf"
CONF_SNIPPET="/etc/mosquitto/conf.d/scoresheet-acl.conf"

for f in acl.conf passwd; do
  # Never follow a link: this runs as root on files another user wrote.
  if [[ -L "$SRC/$f" || ! -f "$SRC/$f" ]]; then
    echo "Missing $SRC/$f (or not a regular file)" >&2
    exit 1
  fi
done

sudo install -o root -g mosquitto -m 640 "$SRC/passwd" "$PASSWD_FILE"
sudo install -o root -g mosquitto -m 640 "$SRC/acl.conf" "$ACL_FILE"
printf 'password_file %s\nacl_file %s\n' "$PASSWD_FILE" "$ACL_FILE" | sudo tee "$CONF_SNIPPET" >/dev/null

echo "Reloading mosquitto (SIGHUP, connections stay up)..."
sudo kill -HUP "$(pidof mosquitto)" 2>/dev/null || sudo systemctl reload mosquitto
