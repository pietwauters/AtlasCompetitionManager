#!/usr/bin/env bash
# install-authenticator-service.sh — makes the authenticator its own service with its own
# user, on an existing or a freshly installed Atlas (docs/authenticator-step3-design.md).
# On a new machine it also makes the CA and all certificates: that needs only Atlas
# (install.sh) and Mosquitto (scripts/provision-broker.sh).
#
#   sudo bash scripts/install-authenticator-service.sh            install or repair
#   sudo bash scripts/install-authenticator-service.sh --update   only the service: Atlas and
#                                                                 the broker keep running
#   ... --paired-only or --open                                  only for a new installation: who may
#                                                                 send scores (otherwise it asks)
#   sudo bash scripts/install-authenticator-service.sh --revert   back to embedded
#
# The installation itself is the authenticator's own (https://github.com/OpenPiste/authenticator);
# this does Atlas's part.
#
# Safe to run twice. Not during a competition: Atlas stops for a moment and the broker
# restarts. Paired devices need nothing: the CA, their certificates and passwords stay.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALLER="$DIR/node_modules/openpiste-authenticator/scripts/install.sh"
[[ -f "$INSTALLER" ]] || { echo "The authenticator is not in node_modules. As Atlas's user, run first: npm ci --omit=dev" >&2; exit 1; }
CTL=/usr/local/sbin/openpiste-authenticator
APP=/opt/openpiste-authenticator
DATA=/var/lib/openpiste-authenticator
ENV_FILE=/etc/default/openpiste-authenticator
UNIT_FILE=/etc/systemd/system/openpiste-authenticator.service
SUDOERS=/etc/sudoers.d/openpiste-authenticator
AUTH_USER=openpiste-auth
ADMIN_GROUP=openpiste-auth-admin
MARK="#moved-to-authenticator# "
STAMP="$(date +%Y%m%d%H%M%S)"

if [[ $EUID -ne 0 ]]; then echo "Run this with sudo." >&2; exit 1; fi
ATLAS_USER="$(stat -c %U "$DIR/server.js")"
cd "$DIR"

as_atlas() { sudo -u "$ATLAS_USER" -H "$@"; }

set_mode() { # writes AUTHENTICATOR=<mode> in Atlas's .env
  as_atlas touch "$DIR/.env"
  as_atlas sed -i '/^AUTHENTICATOR=/d' "$DIR/.env"
  [[ -z "$(tail -c1 "$DIR/.env")" ]] || echo | as_atlas tee -a "$DIR/.env" >/dev/null
  echo "AUTHENTICATOR=$1" | as_atlas tee -a "$DIR/.env" >/dev/null
}

stop_atlas() { as_atlas pm2 stop atlas >/dev/null 2>&1 || true; }

# The whole pm2 daemon, not only Atlas: a running daemon does not notice that its user
# joined a group. Other apps in the same pm2 come back too.
restart_pm2() {
  if ! as_atlas pm2 describe atlas >/dev/null 2>&1; then
    echo "Atlas is not in pm2: start it yourself, from a new login of $ATLAS_USER."
    return
  fi
  as_atlas pm2 start atlas >/dev/null
  as_atlas pm2 save >/dev/null
  as_atlas pm2 kill >/dev/null
  if [[ -f "/etc/systemd/system/pm2-$ATLAS_USER.service" ]]; then
    systemctl restart "pm2-$ATLAS_USER"
  else
    as_atlas pm2 resurrect >/dev/null
  fi
}

backup_data() {
  local file="/var/backups/atlas-data-$STAMP.tar.gz"
  mkdir -p /var/backups
  (umask 077; tar -czf "$file" -C "$DIR" data $([[ -d "$DATA" ]] && echo "-C / ${DATA#/}"))
  echo "Backup: $file (contains the CA key; delete it when all is well)"
}

revert() {
  echo "==> Back to the authenticator embedded in Atlas"
  stop_atlas
  systemctl disable --now openpiste-authenticator-renew.timer >/dev/null 2>&1 || true
  systemctl disable --now openpiste-authenticator >/dev/null 2>&1 || true
  backup_data
  if [[ -f "$DATA/tls/ca.key" ]]; then
    install -d -o "$ATLAS_USER" -g "$ATLAS_USER" "$DIR/data/tls" "$DIR/data/authenticator"
    for f in ca.key ca.crt ca.crl ca.srl; do
      if [[ -f "$DATA/tls/$f" ]]; then cp "$DATA/tls/$f" "$DIR/data/tls/$f"; fi
    done
    if [[ -d "$DATA/tls/ca-db" ]]; then cp -r "$DATA/tls/ca-db" "$DIR/data/tls/"; fi
    cp "$DATA"/authenticator.db* "$DIR/data/authenticator/"
    chown -R "$ATLAS_USER:$ATLAS_USER" "$DIR/data/tls" "$DIR/data/authenticator"
    chmod 600 "$DIR/data/tls/ca.key"
    cmp "$DATA/tls/ca.key" "$DIR/data/tls/ca.key"
    mv "$DATA" "$DATA.reverted-$STAMP"
    echo "The service's own copy is kept in $DATA.reverted-$STAMP"
  fi
  rm -f "$UNIT_FILE" "${UNIT_FILE%.service}"-renew.{service,timer} "$SUDOERS" "$ENV_FILE" "$CTL"
  rm -rf "$APP"
  systemctl daemon-reload
  { grep -rl "^$MARK" /etc/sudoers.d 2>/dev/null || true; } | xargs -r sed -i "s|^$MARK||"
  set_mode embedded
  bash "$DIR/scripts/sync-mosquitto-scoresheet-acl.sh"
  restart_pm2
  echo "Done. The user $AUTH_USER and group $ADMIN_GROUP are left in place."
}

if [[ "${1:-}" == "--revert" ]]; then revert; exit 0; fi
CMS=(--cms-user "$ATLAS_USER" --cms-dir "$DIR/data/tls" --cms-restart "pm2 restart atlas")
if [[ "${1:-}" == "--update" ]]; then exec bash "$INSTALLER" "${CMS[@]}"; fi
ACCESS=()
if [[ "${1:-}" == --paired-only || "${1:-}" == --open ]]; then ACCESS=("$1"); shift; fi
if [[ -n "${1:-}" ]]; then echo "Unknown option: $1" >&2; exit 2; fi

MOVE=()
if [[ -f "$DIR/data/tls/ca.key" || ! -f "$DATA/authenticator.db" ]]; then
  MOVE=(--from-embedded "$DIR/data/authenticator" "$DIR/data/tls")
fi
# The slow part, and the one that needs internet, while Atlas keeps running.
bash "$INSTALLER" "${CMS[@]}" "${MOVE[@]}" "${ACCESS[@]}" --only-code

trap 'echo "" >&2; echo "FAILED. Fix the cause and run this again, or go back with:" >&2; echo "  sudo bash scripts/install-authenticator-service.sh --revert" >&2' ERR

stop_atlas
if [[ ${#MOVE[@]} -gt 0 ]]; then
  if [[ -f "$DIR/data/tls/ca.key" ]]; then backup_data; fi
  # Brings the authenticator's own database up to date first, also on an installation
  # that never ran it.
  as_atlas env AUTHENTICATOR=embedded node -e "require('./db/migrator').migrate(); require('./lib/authenticatorPaths'); require('openpiste-authenticator/db').pragma('wal_checkpoint(TRUNCATE)')"
fi
bash "$INSTALLER" "${CMS[@]}" --skip-code "${MOVE[@]}" "${ACCESS[@]}"

# Atlas's own grant for the CRL push is no longer needed.
{ grep -rlE "^[^#].*$DIR/scripts/push-tier-a-crl.sh" /etc/sudoers.d 2>/dev/null || true; } \
  | xargs -r sed -i -E "s|^([^#].*$DIR/scripts/push-tier-a-crl.sh)|$MARK\1|"
set_mode service
restart_pm2
trap - ERR
