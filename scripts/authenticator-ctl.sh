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
    read -rsp "New password (at least 10 characters): " NEW; echo
    read -rsp "Once more: " AGAIN; echo
    if [[ "$NEW" != "$AGAIN" ]]; then echo "Not the same. Nothing changed." >&2; exit 1; fi
    printf '%s' "$NEW" | as_auth set-password
    ;;
  issue-cms)
    make_out
    as_auth issue-cms "$OUT"
    install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 600 "$OUT/software-client.key" "$ATLAS_DIR/data/tls/software-client.key"
    install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 644 "$OUT/software-client.crt" "$ATLAS_DIR/data/tls/software-client.crt"
    echo "Restart Atlas to use it, then run: sudo openpiste-authenticator acl && sudo openpiste-authenticator crl"
    ;;
  server-cert)
    make_out
    CA_DIR="$DATA/tls" TLS_DIR="$OUT" bash "$ATLAS_DIR/scripts/generate-tls-cert.sh" >/dev/null
    chown "$AUTH_USER" "$DATA"/tls/ca.srl 2>/dev/null || true
    install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 600 "$OUT/server.key" "$ATLAS_DIR/data/tls/server.key"
    install -o "$ATLAS_USER" -g "$ATLAS_USER" -m 644 "$OUT/server.crt" "$ATLAS_DIR/data/tls/server.crt"
    bash "$ATLAS_DIR/scripts/install-broker-cert.sh"
    echo "Restart Atlas to use the new certificate for HTTPS."
    ;;
  status)
    systemctl --no-pager --lines=15 status "$UNIT" || true
    ;;
  *)
    sed -n '2,22s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
    exit 2
    ;;
esac
