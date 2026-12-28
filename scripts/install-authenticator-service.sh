#!/usr/bin/env bash
# install-authenticator-service.sh — makes the authenticator its own service with its own
# user, on an existing or a freshly installed Atlas (docs/authenticator-step3-design.md).
# On a new machine it also makes the CA and all certificates: that needs only Atlas
# (install.sh) and Mosquitto (scripts/provision-broker.sh).
#
#   sudo bash scripts/install-authenticator-service.sh            install or repair
#   sudo bash scripts/install-authenticator-service.sh --revert   back to embedded
#
# Safe to run twice. Not during a competition: Atlas stops for a moment and the broker
# restarts. Paired devices need nothing: the CA, their certificates and passwords stay.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CTL_SRC="$DIR/scripts/authenticator-ctl.sh"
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
  rm -f "$UNIT_FILE" "$SUDOERS" "$ENV_FILE" "$CTL"
  rm -rf "$APP"
  systemctl daemon-reload
  { grep -rl "^$MARK" /etc/sudoers.d 2>/dev/null || true; } | xargs -r sed -i "s|^$MARK||"
  set_mode embedded
  bash "$DIR/scripts/sync-mosquitto-scoresheet-acl.sh"
  restart_pm2
  echo "Done. The user $AUTH_USER and group $ADMIN_GROUP are left in place."
}

if [[ "${1:-}" == "--revert" ]]; then revert; exit 0; fi
if [[ -n "${1:-}" ]]; then echo "Unknown option: $1" >&2; exit 2; fi

echo "==> Checking"
fail() { echo "$1" >&2; exit 1; }
[[ -d /run/systemd/system ]] || fail "This needs systemd."
command -v mosquitto >/dev/null || fail "Mosquitto is not on this machine; the authenticator must run next to it."
NEW_CA=0
if [[ ! -f "$DIR/data/tls/ca.key" && ! -f "$DATA/tls/ca.key" ]]; then
  # A certificate without its key: there was a CA, and paired devices still trust it.
  [[ ! -f "$DIR/data/tls/ca.crt" && ! -f "$DATA/tls/ca.crt" ]] \
    || fail "The key of this machine's CA is missing. Restore it from a backup. To start with a new CA, and pair every device again, delete ca.crt in $DIR/data/tls and $DATA/tls first."
  NEW_CA=1
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)||(a===20&&b>=19)?0:1)' \
  || fail "Node 20.19 or later is needed (this is $(node --version))."

echo "==> User and group"
getent group "$ADMIN_GROUP" >/dev/null || groupadd --system "$ADMIN_GROUP"
id "$AUTH_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$AUTH_USER"
usermod -aG "$ADMIN_GROUP" "$ATLAS_USER"

echo "==> Installing the code in $APP (Atlas keeps running)"
echo "ATLAS_DIR=$(printf %q "$DIR")" > "$ENV_FILE"
bash "$CTL_SRC" install-code

trap 'echo "" >&2; echo "FAILED. Fix the cause and run this again, or go back with:" >&2; echo "  sudo bash scripts/install-authenticator-service.sh --revert" >&2' ERR

stop_atlas
systemctl stop openpiste-authenticator 2>/dev/null || true
if [[ $NEW_CA == 0 ]]; then backup_data; fi

install -d -o "$AUTH_USER" -g "$AUTH_USER" -m 700 "$DATA" "$DATA/tls"
if [[ -f "$DIR/data/tls/ca.key" || ( $NEW_CA == 1 && ! -f "$DATA/authenticator.db" ) ]]; then
  echo "==> Moving the authenticator's data to $DATA"
  # Brings the authenticator's own database up to date first, also on an installation
  # that never ran it.
  as_atlas env AUTHENTICATOR=embedded node -e "require('./db/migrator').migrate(); require('./authenticator/db').pragma('wal_checkpoint(TRUNCATE)')"
  rm -f "$DATA"/authenticator.db*
  cp "$DIR"/data/authenticator/authenticator.db* "$DATA/"
  for f in ca.key ca.crt ca.crl ca.srl; do
    if [[ -f "$DIR/data/tls/$f" ]]; then cp "$DIR/data/tls/$f" "$DATA/tls/$f"; fi
  done
  if [[ -d "$DIR/data/tls/ca-db" ]]; then rm -rf "$DATA/tls/ca-db"; cp -r "$DIR/data/tls/ca-db" "$DATA/tls/ca-db"; fi
  chown -R "$AUTH_USER:$AUTH_USER" "$DATA"
  if [[ $NEW_CA == 0 ]]; then
    chmod 600 "$DATA/tls/ca.key"
    cmp "$DIR/data/tls/ca.key" "$DATA/tls/ca.key"
  fi
fi
if [[ $NEW_CA == 1 ]]; then
  echo "==> New CA, server certificate and TLS listeners"
  "$CTL" create-ca
fi
# Proves that the new user can use both before the originals go.
sudo -u "$AUTH_USER" env AUTHENTICATOR_DATA_DIR="$DATA" node "$APP/authenticator/cli.js" identity
rm -rf "$DIR/data/tls/ca.key" "$DIR/data/tls/ca.crl" "$DIR/data/tls/ca.srl" "$DIR/data/tls/ca-db" "$DIR/data/authenticator"

if [[ ! -f "$DIR/data/tls/server.crt" ]] || ! grep -rqs "^listener 8883" /etc/mosquitto/mosquitto.conf /etc/mosquitto/conf.d; then
  echo "==> Server certificate and TLS listeners"
  "$CTL" server-cert
fi
if [[ ! -f "$DIR/data/tls/software-client.crt" ]]; then
  echo "==> Atlas's certificate for the broker"
  "$CTL" issue-cms
fi

echo "==> Service and sudo grant"
cat > "$UNIT_FILE" <<UNIT
[Unit]
Description=OpenPiste authenticator (provisioning authority)
Wants=network-online.target
After=network-online.target mosquitto.service time-sync.target

[Service]
User=$AUTH_USER
Group=$ADMIN_GROUP
Environment=AUTHENTICATOR_DATA_DIR=$DATA
Environment=AUTHENTICATOR_SOCKET=/run/openpiste-authenticator/admin.sock
ExecStart=$(command -v node) $APP/authenticator/server.js
WorkingDirectory=$APP
RuntimeDirectory=openpiste-authenticator
RuntimeDirectoryMode=0750
UMask=0077
Restart=on-failure
RestartSec=5
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
echo "$AUTH_USER ALL=(root) NOPASSWD: $APP/scripts/push-tier-a-crl.sh" > "$SUDOERS.tmp"
chmod 440 "$SUDOERS.tmp"
visudo -cqf "$SUDOERS.tmp"
mv "$SUDOERS.tmp" "$SUDOERS"
# Atlas's own grant for the CRL push is no longer needed.
{ grep -rlE "^[^#].*$DIR/scripts/push-tier-a-crl.sh" /etc/sudoers.d 2>/dev/null || true; } \
  | xargs -r sed -i -E "s|^([^#].*$DIR/scripts/push-tier-a-crl.sh)|$MARK\1|"
systemctl daemon-reload

echo "==> Broker: ACL with the authenticator's identity, current CRL"
"$CTL" acl
"$CTL" crl

echo "==> Starting"
systemctl enable openpiste-authenticator >/dev/null 2>&1
systemctl restart openpiste-authenticator
set_mode service
restart_pm2

echo "==> Checking the result"
ok=1
check() { if "${@:2}" >/dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1"; ok=0; fi; }
sock() { curl -sf -m 10 --unix-socket /run/openpiste-authenticator/admin.sock -X POST -d '[]' http://localhost/presence; }
connected() {
  local i
  for i in $(seq 15); do
    journalctl -u openpiste-authenticator --since "-2min" --no-pager | grep -q "connected to .* as authenticator" && return 0
    sleep 1
  done
  return 1
}
check "service connected to the broker as 'authenticator'" connected
check "Atlas's user reaches the authenticator" sudo -u "$ATLAS_USER" bash -c "$(declare -f sock); sock"
check "Atlas's user cannot read the CA key" bash -c "! sudo -u '$ATLAS_USER' cat '$DATA/tls/ca.key'"
check "another user cannot reach the authenticator" bash -c "$(declare -f sock); ! sudo -u nobody bash -c \"\$(declare -f sock); sock\""
trap - ERR
if [[ $ok == 1 ]]; then
  echo "Done. Set the password of its page, https://openpiste.local:3444, with:"
  echo "  sudo openpiste-authenticator password"
else
  echo "Something is not right. Look at: journalctl -u openpiste-authenticator -n 50" >&2
  exit 1
fi
