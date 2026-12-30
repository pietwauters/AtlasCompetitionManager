#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Piet Wauters
# install.sh — installs the authenticator as a service with its own user, next to Mosquitto,
# or updates or repairs it: it can be run again at any time. The version is that of the
# folder it is in. A new installation gets a new CA; an existing one keeps everything.
#
#   sudo bash scripts/install.sh [options]
#
#   --cms-user <user>      who the competition software (CMS) runs as; may ask the
#                          authenticator for its warnings and gets the certificates below
#   --cms-dir <folder>     where the CMS wants ca.crt, software-client.crt and .key (for the
#                          broker) and server.crt and .key (for its own HTTPS)
#   --cms-restart <cmd>    restarts the CMS, as its own user; after a restore
#                          (these three are remembered for the next time)
#   --from-embedded <data folder> <CA folder>
#                          moves the data of an authenticator that was part of the CMS. Stop
#                          the CMS first.
#   --paired-only, --open  only for a new installation: who may send scores. Open is only for
#                          testing. Without it this asks, or takes --paired-only when there is
#                          nobody to answer. Later: sudo openpiste-authenticator access
#   --only-code            installs just the code, so that the CMS can stay up meanwhile;
#   --skip-code            everything else
#
# The first time it restarts the broker. Updates only reload it: devices stay connected.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CTL=/usr/local/sbin/openpiste-authenticator
APP=/opt/openpiste-authenticator
DATA=/var/lib/openpiste-authenticator
ENV_FILE=/etc/default/openpiste-authenticator
UNIT_FILE=/etc/systemd/system/openpiste-authenticator.service
SUDOERS=/etc/sudoers.d/openpiste-authenticator
AUTH_USER=openpiste-auth
ADMIN_GROUP=openpiste-auth-admin

fail() { echo "$1" >&2; exit 1; }
if [[ $EUID -ne 0 ]]; then fail "Run this with sudo."; fi

CMS_USER=""; CMS_DIR=""; CMS_RESTART=""
if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi
OLD_DATA=""; OLD_TLS=""; CODE=1; REST=1; ACCESS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --cms-user)      CMS_USER="${2:?$1 needs a value}"; shift 2 ;;
    --cms-dir)       CMS_DIR="${2:?$1 needs a value}"; shift 2 ;;
    --cms-restart)   CMS_RESTART="${2:?$1 needs a value}"; shift 2 ;;
    --from-embedded) OLD_DATA="${2:?$1 needs two folders}"; OLD_TLS="${3:?$1 needs two folders}"; shift 3 ;;
    --paired-only|--open) ACCESS="${1#--}"; shift ;;
    --only-code)     REST=0; shift ;;
    --skip-code)     CODE=0; shift ;;
    *) fail "Unknown option: $1" ;;
  esac
done

for v in OLD_DATA OLD_TLS; do if [[ -n "${!v}" ]]; then printf -v "$v" '%s' "$(realpath -m "${!v}")"; fi; done
cd / # the authenticator's user may not be allowed to read the folder this was started from

echo "==> Checking"
[[ -d /run/systemd/system ]] || fail "This needs systemd."
command -v mosquitto >/dev/null || fail "Mosquitto is not on this machine; the authenticator must run next to it. scripts/provision-broker.sh installs it."
for c in openssl python3 curl; do command -v "$c" >/dev/null || fail "Install $c first."; done
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)||(a===20&&b>=19)?0:1)' \
  || fail "Node 20.19 or later is needed (this is $(node --version 2>/dev/null || echo none))."
if [[ -n "$CMS_USER" ]]; then id "$CMS_USER" >/dev/null 2>&1 || fail "There is no user $CMS_USER."; fi
if [[ -n "$CMS_DIR" ]]; then
  [[ "$CMS_DIR" == /* ]] || fail "--cms-dir needs a full path."
  [[ -n "$CMS_USER" ]] || fail "--cms-dir also needs --cms-user: who may read the keys in it?"
fi
if [[ "$(hostname -s)" != openpiste ]]; then
  echo "Note: this machine is called $(hostname -s). Devices look for openpiste.local: set that name before pairing."
fi

NEW_CA=0
if [[ ! -f "$DATA/tls/ca.key" && ! ( -n "$OLD_TLS" && -f "$OLD_TLS/ca.key" ) ]]; then
  # A certificate without its key: there was a CA, and paired devices still trust it.
  for d in "$DATA/tls" "$OLD_TLS" "$CMS_DIR"; do
    [[ -z "$d" || ! -f "$d/ca.crt" ]] || fail "The key of this machine's CA is missing, but its certificate is in $d. Restore a backup. To start with a new CA, and pair every device again, delete that ca.crt first."
  done
  NEW_CA=1
fi
if [[ $NEW_CA == 0 && -n "$ACCESS" ]]; then fail "This is not a new installation. Use: sudo openpiste-authenticator access $ACCESS"; fi
if [[ $NEW_CA == 1 && $REST == 1 && -z "$ACCESS" ]]; then
  ACCESS=paired-only
  if [[ -t 0 ]]; then
    echo ""
    echo "Who may send scores to this broker?"
    echo "  1  Only paired devices. For competitions."
    echo "  2  Everybody on the network. Only for testing: anybody can send false scores."
    while :; do
      read -rp "Your choice [1]: " answer
      case "$answer" in ""|1) break ;; 2) ACCESS=open; break ;; esac
    done
  fi
fi

install_code() {
  local stage
  echo "==> Installing the code in $APP"
  rm -rf /opt/.openpiste-authenticator.* # from an attempt that was interrupted
  stage="$(mktemp -d /opt/.openpiste-authenticator.XXXXXX)"
  (cd "$SRC" && tar --exclude=./node_modules --exclude=./test --exclude=./.git -cf - .) | tar -xf - -C "$stage"
  # npm runs package install scripts: as the unprivileged user, never as root.
  chown -R "$AUTH_USER" "$stage"
  if ! (cd "$stage" && sudo -u "$AUTH_USER" env HOME="$stage" npm ci --omit=dev --no-audit --no-fund); then
    rm -rf "$stage"
    fail "npm could not install the packages, see above. Nothing changed."
  fi
  rm -rf "$stage/.npm"
  chown -R root:root "$stage"
  chmod -R u=rwX,go=rX "$stage"
  sudo -u "$AUTH_USER" node -e "require('$stage/node_modules/better-sqlite3')(':memory:')"
  rm -rf "$APP.old"
  if [[ -d "$APP" ]]; then mv "$APP" "$APP.old"; fi
  mv "$stage" "$APP"
  rm -rf "$APP.old"
  install -o root -g root -m 755 "$APP/scripts/authenticator-ctl.sh" "$CTL"
}

echo "==> User and settings"
getent group "$ADMIN_GROUP" >/dev/null || groupadd --system "$ADMIN_GROUP"
id "$AUTH_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$AUTH_USER"
if [[ -n "$CMS_USER" ]]; then usermod -aG "$ADMIN_GROUP" "$CMS_USER"; fi
{
  echo "# Written by the authenticator's scripts/install.sh"
  printf 'SOURCE_DIR=%q\nCMS_USER=%q\nCMS_DIR=%q\nCMS_RESTART=%q\n' "$SRC" "$CMS_USER" "$CMS_DIR" "$CMS_RESTART"
} > "$ENV_FILE"

if [[ $CODE == 1 ]]; then install_code; fi
if [[ $REST == 0 ]]; then exit 0; fi
[[ -x "$CTL" ]] || fail "The code is not installed yet: run this without --skip-code."

as_auth() { sudo -u "$AUTH_USER" env AUTHENTICATOR_DATA_DIR="$DATA" node "$APP/cli.js" "$@"; }

install -d -o "$AUTH_USER" -g "$AUTH_USER" -m 700 "$DATA" "$DATA/tls"
if [[ -n "$OLD_DATA" ]] && [[ -f "$OLD_TLS/ca.key" || ( $NEW_CA == 1 && ! -f "$DATA/authenticator.db" ) ]]; then
  echo "==> Moving the authenticator's data to $DATA"
  systemctl stop openpiste-authenticator 2>/dev/null || true
  rm -f "$DATA"/authenticator.db*
  cp "$OLD_DATA"/authenticator.db* "$DATA/"
  for f in ca.key ca.crt ca.crl ca.srl; do
    if [[ -f "$OLD_TLS/$f" ]]; then cp "$OLD_TLS/$f" "$DATA/tls/$f"; fi
  done
  if [[ -d "$OLD_TLS/ca-db" ]]; then rm -rf "$DATA/tls/ca-db"; cp -r "$OLD_TLS/ca-db" "$DATA/tls/ca-db"; fi
  chown -R "$AUTH_USER:$AUTH_USER" "$DATA"
  if [[ $NEW_CA == 0 ]]; then
    chmod 600 "$DATA/tls/ca.key"
    cmp "$OLD_TLS/ca.key" "$DATA/tls/ca.key"
  fi
fi
if [[ $NEW_CA == 1 ]]; then
  as_auth access "$ACCESS" >/dev/null # before the CA: without a CA, a second attempt asks again
  echo "==> New CA, server certificate and TLS listeners"
  "$CTL" create-ca
fi
# Proves that the new user can use both before the originals go.
as_auth identity
if [[ -n "$OLD_DATA" ]]; then
  rm -rf "$OLD_TLS/ca.key" "$OLD_TLS/ca.crl" "$OLD_TLS/ca.srl" "$OLD_TLS/ca-db"
  rm -f "$OLD_DATA"/authenticator.db*
  rmdir "$OLD_DATA" 2>/dev/null || true # may hold something else, such as before-restore-…
fi

if ! grep -rqs "^listener 8883" /etc/mosquitto/mosquitto.conf /etc/mosquitto/conf.d || [[ -n "$CMS_DIR" && ! -f "$CMS_DIR/server.crt" ]]; then
  echo "==> Server certificate and TLS listeners"
  "$CTL" server-cert
fi
if [[ -n "$CMS_DIR" && ! -f "$CMS_DIR/software-client.crt" ]]; then
  echo "==> The competition software's certificate for the broker"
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
ExecStart=$(command -v node) $APP/server.js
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
systemctl daemon-reload

echo "==> Broker: access rules and current CRL"
"$CTL" crl

echo "==> Starting"
systemctl enable openpiste-authenticator >/dev/null 2>&1
SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
systemctl restart openpiste-authenticator

echo "==> Checking the result"
ok=1
check() { if "${@:2}" >/dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1"; ok=0; fi; }
sock() { curl -sf -m 10 --unix-socket /run/openpiste-authenticator/admin.sock -X POST -d '[]' http://localhost/presence; }
connected() {
  local i
  for i in $(seq 15); do
    journalctl -u openpiste-authenticator --since "$SINCE" --no-pager | grep -q "connected to .* as authenticator" && return 0
    sleep 1
  done
  return 1
}
check "service connected to the broker as 'authenticator'" connected
if [[ -n "$CMS_USER" ]]; then
  check "$CMS_USER reaches the authenticator" sudo -u "$CMS_USER" bash -c "$(declare -f sock); sock"
  check "$CMS_USER cannot read the CA key" bash -c "! sudo -u '$CMS_USER' cat '$DATA/tls/ca.key'"
fi
check "another user cannot reach the authenticator" bash -c "$(declare -f sock); ! sudo -u nobody bash -c \"\$(declare -f sock); sock\""
if [[ $ok != 1 ]]; then
  echo "Something is not right. Look at: journalctl -u openpiste-authenticator -n 50" >&2
  exit 1
fi
if [[ "$(as_auth access)" == open ]]; then
  echo "This system is open: anybody on the network can send scores. Before a competition:"
  echo "  sudo openpiste-authenticator access paired-only"
fi
if as_auth has-password >/dev/null 2>&1; then
  echo "Done."
else
  echo "Done. Set the password of its page, https://openpiste.local:3444, with:"
  echo "  sudo openpiste-authenticator password"
fi
