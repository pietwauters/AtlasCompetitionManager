#!/usr/bin/env bash
# authenticator-ctl.sh — operates the authenticator service. Installed root-owned as
# /usr/local/sbin/openpiste-authenticator by scripts/install-authenticator-service.sh.
#
#   sudo openpiste-authenticator acl          push ACL and passwords to the broker (after
#                                             changing the username/password pool)
#   sudo openpiste-authenticator add-slots apparatus 20
#                                             room for more devices of a role
#   sudo openpiste-authenticator add-credentials 10
#                                             more user names and passwords, for the
#                                             e-scoresheet
#   sudo openpiste-authenticator crl          renew and push the CRL, and the ACL (takes
#                                             the rights of a revoked device that is
#                                             still connected); pistes stay connected
#   sudo openpiste-authenticator update       install the authenticator code from Atlas's
#                                             folder (after git pull) and restart it
#   sudo openpiste-authenticator password     set the password of its web page,
#                                             https://openpiste.local:3444
#   sudo openpiste-authenticator backup [file]
#                                             an encrypted backup of the CA, the paired
#                                             devices and the page's password
#   sudo openpiste-authenticator restore <file>
#                                             put it back, here or on another machine
#   sudo openpiste-authenticator issue-cms    new broker certificate for Atlas
#   sudo openpiste-authenticator server-cert  new server certificate, same CA; restarts
#                                             the broker
#   sudo openpiste-authenticator status
set -euo pipefail

APP=/opt/openpiste-authenticator
DATA=/var/lib/openpiste-authenticator
ENV_FILE=/etc/default/openpiste-authenticator
UNIT=openpiste-authenticator
AUTH_USER=openpiste-auth

if [[ $EUID -ne 0 ]]; then echo "Run this with sudo." >&2; exit 1; fi
if [[ ! -f "$ENV_FILE" ]]; then echo "Missing $ENV_FILE: is the service installed?" >&2; exit 1; fi
# shellcheck disable=SC1090
source "$ENV_FILE"
ATLAS_USER="$(stat -c %U "$ATLAS_DIR/server.js")"
CALLER_DIR="$PWD"
cd / # the caller's folder may be closed to the authenticator's user

as_auth() {
  sudo -u "$AUTH_USER" env AUTHENTICATOR_DATA_DIR="$DATA" node "$APP/authenticator/cli.js" "$@"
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

# These two take a folder, or make one.
issue_cms() {
  if [[ -z "${1:-}" ]]; then make_out; fi
  as_auth issue-cms "$OUT"
  install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 600 "$OUT/software-client.key" "$ATLAS_DIR/data/tls/software-client.key"
  install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 644 "$OUT/software-client.crt" "$ATLAS_DIR/data/tls/software-client.crt"
}

server_cert() {
  if [[ -z "${1:-}" ]]; then make_out; fi
  CA_DIR="$DATA/tls" TLS_DIR="$OUT" bash "$ATLAS_DIR/scripts/generate-tls-cert.sh" >/dev/null
  chown "$AUTH_USER:$AUTH_USER" "$DATA"/tls/ca.*
  install -d -o "$ATLAS_USER" -g "$ATLAS_USER" "$ATLAS_DIR/data/tls"
  install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 644 "$DATA/tls/ca.crt" "$ATLAS_DIR/data/tls/ca.crt"
  install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 600 "$OUT/server.key" "$ATLAS_DIR/data/tls/server.key"
  install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 644 "$OUT/server.crt" "$ATLAS_DIR/data/tls/server.crt"
  bash "$ATLAS_DIR/scripts/install-broker-cert.sh"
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

install_code() {
  local stage
  stage="$(mktemp -d /opt/.openpiste-authenticator.XXXXXX)"
  mkdir -p "$stage/scripts"
  cp -r "$ATLAS_DIR/authenticator" "$stage/authenticator"
  rm -rf "$stage/authenticator/node_modules" "$stage/authenticator/poc"
  install -m 755 "$ATLAS_DIR"/scripts/{push-tier-a-crl,push-broker-files,authenticator-ctl}.sh "$stage/scripts/"
  # npm runs package install scripts: as the unprivileged user, never as root.
  chown -R "$AUTH_USER" "$stage"
  (cd "$stage/authenticator" && sudo -u "$AUTH_USER" env HOME="$stage" npm ci --omit=dev --no-audit --no-fund)
  rm -rf "$stage/.npm"
  chown -R root:root "$stage"
  chmod -R u=rwX,go=rX "$stage"
  sudo -u "$AUTH_USER" node -e "require('$stage/authenticator/node_modules/better-sqlite3')(':memory:')"
  rm -rf "$APP.old"
  if [[ -d "$APP" ]]; then mv "$APP" "$APP.old"; fi
  mv "$stage" "$APP"
  rm -rf "$APP.old"
  install -o root -g root -m 755 "$APP/scripts/authenticator-ctl.sh" /usr/local/sbin/openpiste-authenticator
}

case "${1:-}" in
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
  install-code) install_code ;;
  update)
    install_code
    systemctl restart "$UNIT"
    echo "Authenticator updated and restarted."
    # The new version may have other access rules. The installed command, not this script,
    # which is still the old version.
    exec /usr/local/sbin/openpiste-authenticator acl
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
    echo "Restart Atlas to use it, then run: sudo openpiste-authenticator acl && sudo openpiste-authenticator crl"
    ;;
  create-ca) # only for the installer, on a new machine
    if [[ -f "$DATA/tls/ca.key" ]]; then echo "There is a CA already." >&2; exit 1; fi
    server_cert # makes the CA too when there is none
    ;;
  server-cert)
    if [[ ! -f "$DATA/tls/ca.key" ]]; then echo "No CA in $DATA/tls." >&2; exit 1; fi
    server_cert
    echo "Restart Atlas to use the new certificate for HTTPS."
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
    echo "==> New certificates for Atlas and the broker, from the restored CA"
    issue_cms "$WORK"
    server_cert "$WORK"
    echo "==> Access rules and revocation list"
    as_auth broker-files "$WORK"
    "$APP/scripts/push-broker-files.sh" "$WORK"
    as_auth broker-files-installed "$WORK"
    as_auth refresh-crl
    "$APP/scripts/push-tier-a-crl.sh"
    systemctl start "$UNIT"
    sudo -u "$ATLAS_USER" -H pm2 restart atlas >/dev/null || echo "Restart Atlas yourself."
    rm -rf "$WORK"
    trap - EXIT
    echo "Done. Atlas's own data has its own backup: sudo bash scripts/restore-atlas.sh <file>"
    echo "Never switch on the other machine again in this network."
    ;;
  status)
    systemctl --no-pager --lines=15 status "$UNIT" || true
    ;;
  *)
    sed -n '2,27s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
