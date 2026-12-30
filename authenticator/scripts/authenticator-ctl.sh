#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# authenticator-ctl.sh — operates the authenticator service. Installed root-owned as
# /usr/local/sbin/openpiste-authenticator by install.sh.
#
#   sudo openpiste-authenticator acl          push ACL and passwords to the broker (after
#                                             changing the username/password pool)
#   sudo openpiste-authenticator access       who may send scores: only paired devices, or
#                                             everybody (open)
#   sudo openpiste-authenticator access paired-only
#                                             before a competition: disconnects every piste
#                                             for a moment
#   sudo openpiste-authenticator access open  only for testing
#   sudo openpiste-authenticator add-slots apparatus 20
#                                             room for more devices of a role
#   sudo openpiste-authenticator add-credentials 10
#                                             more user names and passwords, for the
#                                             e-scoresheet
#   sudo openpiste-authenticator crl          renew and push the CRL, and the ACL (takes
#                                             the rights of a revoked device that is
#                                             still connected); pistes stay connected
#   sudo openpiste-authenticator update       install the version that is now in the folder
#                                             it was installed from, and restart it
#   sudo openpiste-authenticator password     set the password of its web page,
#                                             https://openpiste.local:3444
#   sudo openpiste-authenticator backup [file]
#                                             an encrypted backup of the CA, the paired
#                                             devices and the page's password
#   sudo openpiste-authenticator restore <file>
#                                             put it back, here or on another machine
#   sudo openpiste-authenticator issue-cms    new broker certificate for the competition
#                                             software
#   sudo openpiste-authenticator server-cert  new server certificate, same CA; restarts
#                                             the broker
#   sudo openpiste-authenticator status
set -euo pipefail

APP=/opt/openpiste-authenticator
DATA=/var/lib/openpiste-authenticator
ENV_FILE=/etc/default/openpiste-authenticator
UNIT=openpiste-authenticator
AUTH_USER=openpiste-auth
BROKER_LOG=/var/log/mosquitto/mosquitto.log

if [[ $EUID -ne 0 ]]; then echo "Run this with sudo." >&2; exit 1; fi
if [[ ! -f "$ENV_FILE" ]]; then echo "Missing $ENV_FILE: is the service installed?" >&2; exit 1; fi
# shellcheck disable=SC1090
source "$ENV_FILE" # SOURCE_DIR, CMS_USER, CMS_DIR, CMS_RESTART: see install.sh
CALLER_DIR="$PWD"
cd / # the caller's folder may be closed to the authenticator's user

as_auth() {
  sudo -u "$AUTH_USER" env AUTHENTICATOR_DATA_DIR="$DATA" node "$APP/cli.js" "$@"
}

# A folder of the authenticator's user, for files that root installs afterwards.
OUT=""
make_out() {
  OUT="$(sudo -u "$AUTH_USER" mktemp -d "$DATA/out.XXXXXX")"
  trap 'rm -rf "$OUT"' EXIT
}

push_acl() {
  make_out
  as_auth broker-files "$OUT"
  "$APP/scripts/push-broker-files.sh" "$OUT"
  as_auth broker-files-installed "$OUT"
}

# For the competition software: <mode> <file in $OUT>...
give_cms() {
  local mode="$1" f; shift
  install -d -o "$CMS_USER" -g "$(id -gn "$CMS_USER")" "$CMS_DIR"
  for f in "$@"; do install -o "$CMS_USER" -g "$(id -gn "$CMS_USER")" -m "$mode" "$f" "$CMS_DIR/$(basename "$f")"; done
}

# These two take a folder, or make one.
issue_cms() {
  if [[ -z "${CMS_DIR:-}" ]]; then echo "No folder for its certificates is known: run install.sh with --cms-user and --cms-dir." >&2; exit 1; fi
  if [[ -z "${1:-}" ]]; then make_out; fi
  as_auth issue-cms "$OUT"
  give_cms 600 "$OUT/software-client.key"
  give_cms 644 "$OUT/software-client.crt" "$DATA/tls/ca.crt"
}

server_cert() {
  if [[ -z "${1:-}" ]]; then make_out; fi
  CA_DIR="$DATA/tls" TLS_DIR="$OUT" bash "$APP/scripts/generate-tls-cert.sh" >/dev/null
  chown "$AUTH_USER:$AUTH_USER" "$DATA"/tls/ca.*
  cp "$DATA/tls/ca.crt" "$OUT/ca.crt"
  if [[ -n "${CMS_DIR:-}" ]]; then
    give_cms 644 "$OUT/ca.crt" "$OUT/server.crt"
    give_cms 600 "$OUT/server.key"
  fi
  TLS_DIR="$OUT" bash "$APP/scripts/install-broker-cert.sh"
}

confirm() {
  local answer
  read -rp "Continue? [y/N] " answer
  if [[ "$answer" != [yY] ]]; then echo "Nothing changed."; exit 1; fi
}

# Devices find this machine by its name. When another one has it, avahi adds a number, and
# keeps that after the other one has gone; starting it again makes it try the name itself.
claim_name() {
  local want got
  if ! systemctl is-active --quiet avahi-daemon; then return 0; fi
  want="$(hostname -s).local"
  systemctl restart avahi-daemon
  sleep 4
  got="$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostNameFqdn | cut -d'"' -f2)" || return 0
  if [[ "$got" != "$want" ]]; then
    echo "Another machine in this network is called $want: probably the one you are replacing." >&2
    echo "Switch it off first. If it is this same machine, with cable and WiFi both on, you can continue." >&2
    confirm
  fi
}

access_paired_only() {
  local without
  echo "Only paired devices will be able to send scores."
  if [[ -r "$BROKER_LOG" ]]; then
    # The older part may not exist: right after the installation, or after the log was rotated.
    without="$({ cat "$BROKER_LOG.1" 2>/dev/null || true; cat "$BROKER_LOG"; } | as_auth without-name)"
    if [[ -n "$without" ]]; then
      echo "Connected now without a certificate or password:"
      echo "$without"
      echo "If one of these sends scores, pair it first. Screens that only read keep working."
    else
      echo "Nobody is connected now without a certificate or password."
    fi
  else
    echo "$BROKER_LOG can't be read, so it isn't known who is connected without a certificate."
  fi
  echo "Devices that are switched off are not in this list."
  echo "Every piste is disconnected for a moment: don't do this during a competition."
  confirm
  # While everybody may still write: afterwards, an ignored device would stay online for good.
  as_auth set-offline || echo "Could not set the devices to offline: some may wrongly be shown as online."
  as_auth access paired-only >/dev/null
  push_acl
  systemctl restart mosquitto
  systemctl restart "$UNIT" # announces it
  echo "Done: only paired devices can send scores."
}

access_open() {
  echo "Anybody on the network will be able to send scores for every piste, and nobody can tell them"
  echo "from real ones. Only for testing: never at a competition."
  confirm
  as_auth access open >/dev/null
  push_acl
  systemctl restart "$UNIT"
  echo "Done: the system is open. To close it: sudo openpiste-authenticator access paired-only"
}

case "${1:-}" in
  access)
    now="$(as_auth access)"
    if [[ -z "${2:-}" ]]; then
      if [[ "$now" == open ]]; then echo "open: anybody on the network can send scores"; else echo "paired-only: only paired devices can send scores"; fi
      exit 0
    fi
    if [[ "$2" != paired-only && "$2" != open ]]; then echo "Choose paired-only or open." >&2; exit 2; fi
    if [[ "$2" == "$now" ]] && as_auth access-chosen; then echo "It is $now already."; exit 0; fi
    if [[ "$2" == open ]]; then access_open; else access_paired_only; fi
    ;;
  acl)
    push_acl
    ;;
  crl)
    # The ACL too: a reload doesn't disconnect a revoked device that is still connected,
    # but without its rules it can no longer publish.
    push_acl
    as_auth refresh-crl
    "$APP/scripts/push-tier-a-crl.sh"
    ;;
  update)
    if [[ ! -f "$SOURCE_DIR/scripts/install.sh" ]]; then
      echo "$SOURCE_DIR is gone: run scripts/install.sh in the folder with the new version." >&2; exit 1
    fi
    exec bash "$SOURCE_DIR/scripts/install.sh"
    ;;
  add-slots)
    as_auth add-slots "${2:-}" "${3:-}"
    push_acl
    ;;
  add-credentials)
    as_auth add-credentials "${2:-10}"
    push_acl
    ;;
  password)
    as_auth set-password
    ;;
  issue-cms)
    issue_cms
    echo "Restart the competition software to use it, then run: sudo openpiste-authenticator acl && sudo openpiste-authenticator crl"
    ;;
  create-ca) # only for the installer, on a new machine
    if [[ -f "$DATA/tls/ca.key" ]]; then echo "There is a CA already." >&2; exit 1; fi
    server_cert # makes the CA too when there is none
    ;;
  server-cert)
    if [[ ! -f "$DATA/tls/ca.key" ]]; then echo "No CA in $DATA/tls." >&2; exit 1; fi
    server_cert
    echo "Restart the competition software if it uses this certificate for HTTPS."
    ;;
  backup)
    cd "$CALLER_DIR"
    FILE="$(realpath "${2:-authenticator-$(date +%Y%m%d-%H%M).backup}")"
    if [[ -e "$FILE" ]]; then echo "$FILE already exists." >&2; exit 1; fi
    cd /
    (umask 077; : > "$FILE")
    if ! as_auth backup - > "$FILE"; then rm -f "$FILE"; exit 1; fi
    sync "$FILE"
    if [[ -n "${SUDO_USER:-}" ]]; then chown "$SUDO_USER" "$FILE" 2>/dev/null || true; fi # not on a FAT stick
    echo "$FILE"
    ;;
  restore)
    cd "$CALLER_DIR"
    if [[ ! -f "${2:-}" ]]; then echo "Usage: sudo openpiste-authenticator restore <file>" >&2; exit 2; fi
    FILE="$(realpath "$2")"
    cd /
    echo "This replaces the CA, the paired devices and the page's password on this machine."
    confirm
    claim_name
    make_out
    install -o "$AUTH_USER" -g "$AUTH_USER" -m 600 "$FILE" "$OUT/backup"
    systemctl stop "$UNIT"
    if ! as_auth restore "$OUT/backup"; then systemctl start "$UNIT"; echo "Nothing changed." >&2; exit 1; fi
    trap 'rm -rf "$OUT"; echo "NOT FINISHED, see above. Fix the cause and run the same command again." >&2' EXIT
    WORK="$OUT"
    echo "==> New certificates from the restored CA"
    if [[ -n "${CMS_DIR:-}" ]]; then issue_cms "$WORK"; fi
    server_cert "$WORK"
    echo "==> Access rules and revocation list"
    as_auth broker-files "$WORK"
    "$APP/scripts/push-broker-files.sh" "$WORK"
    as_auth broker-files-installed "$WORK"
    as_auth refresh-crl
    "$APP/scripts/push-tier-a-crl.sh"
    systemctl start "$UNIT"
    if [[ -z "${CMS_RESTART:-}" || -z "${CMS_USER:-}" ]] || ! sudo -u "$CMS_USER" -H bash -c "$CMS_RESTART" >/dev/null; then
      echo "Restart the competition software yourself: it has a new certificate."
    fi
    rm -rf "$WORK"
    trap - EXIT
    echo "Done. The data of the competition software is not part of this: restore its own backup."
    echo "Never switch on the other machine again in this network."
    ;;
  status)
    systemctl --no-pager --lines=15 status "$UNIT" || true
    ;;
  *)
    sed -n '4,37s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
