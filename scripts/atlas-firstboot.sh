#!/usr/bin/env bash
# atlas-firstboot.sh — TEMPLATE. Not run from this repo checkout directly.
#
# scripts/prepare-pi-firstboot.sh writes a copy of this file onto a freshly
# flashed Raspberry Pi's root filesystem (substituting __TARGET_USER__ for the
# real username), alongside a systemd unit that runs it once on first real
# boot, as root. See docs/pi-image-quickstart.md for the full flow.
#
# Provisions the complete stack unattended, in this order: Atlas itself (install.sh), the
# MQTT broker and local NTP server (provision-broker.sh), and the authenticator, which makes
# the CA and all certificates (install-authenticator-service.sh).
#
# When it fails, for example without internet, it runs again at the next boot: every step it
# calls can be repeated. Once it has succeeded, it never runs again.

set -euo pipefail
LOG=/var/log/atlas-firstboot.log
(umask 077; touch "$LOG") # it will hold a PIN and a password
chmod 600 "$LOG"
exec > >(tee -a "$LOG") 2>&1
trap 'RC=$?; if [[ $RC != 0 ]]; then
  echo "!! NOT finished: stopped with exit code $RC. This runs again at the next boot."
  echo "!! Details: sudo journalctl -u atlas-firstboot"
fi' EXIT

echo "=== Atlas first-boot provisioning started: $(date) ==="

TARGET_USER="__TARGET_USER__"
BRANCH="__BRANCH__"
REPO_URL="https://github.com/pietwauters/AtlasCompetitionManager.git"

# rpi-imager's own OS-customization first-run step creates TARGET_USER earlier
# in boot than this unit runs (After=network-online.target), but wait briefly
# rather than fail instantly if that ordering ever doesn't hold in practice.
for _ in $(seq 1 30); do
  id "$TARGET_USER" &>/dev/null && break
  sleep 2
done
if ! id "$TARGET_USER" &>/dev/null; then
  echo "!! User $TARGET_USER still doesn't exist after 60s — aborting." >&2
  exit 1
fi

TARGET_HOME=$(eval echo "~$TARGET_USER")
APP_DIR="$TARGET_HOME/AtlasCompetitionManager"

echo "==> Installing git"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y git

if [[ ! -d "$APP_DIR/.git" ]]; then
  echo "==> Cloning $REPO_URL ($BRANCH)"
  sudo -u "$TARGET_USER" git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

echo "==> Running install.sh (app, packages, DB, PM2/systemd service, admin account)"
# The certificates come below, from the authenticator.
ATLAS_SKIP_CERTIFICATE=1 SUDO_USER="$TARGET_USER" bash install.sh

# install.sh's own hostname step only runs interactively ([[ -t 0 ]]) — always
# false here (a systemd unit has no tty) — so it's skipped there by design.
# Set it explicitly instead: rpi-imager's OS Customisation would normally have
# done this, but that dialog is confirmed broken on the current default OS
# release (see docs/pi-image-quickstart.md), so nothing else in this flow sets
# it. TLS certs are hardcoded to openpiste.local regardless of the live
# hostname (generate-tls-cert.sh), so ordering relative to that step doesn't
# matter — this only needs to run before "done" is printed at the end.
echo "==> Setting hostname to openpiste"
bash scripts/set-hostname.sh --yes

echo "==> Provisioning MQTT broker + local NTP server"
bash scripts/provision-broker.sh --yes

echo "==> Installing the authenticator: CA, certificates, broker access"
bash scripts/install-authenticator-service.sh

echo "==> Checking that Atlas answers"
PORT="$(sed -n 's/^PORT=//p' .env 2>/dev/null | tr -d ' ' || true)"
ANSWERS=0
for _ in $(seq 1 60); do
  if curl -s -m 5 -o /dev/null "http://localhost:${PORT:-3001}/"; then ANSWERS=1; break; fi
  sleep 2
done
if [[ $ANSWERS == 0 ]]; then
  echo "!! Atlas doesn't answer on port ${PORT:-3001}. See: sudo -u $TARGET_USER pm2 logs atlas" >&2
  exit 1
fi

PAGE_PASSWORD="$(node -e '
  const { randomInt } = require("crypto");
  const letters = "abcdefghjkmnpqrstuvwxyz23456789"; // none that look alike
  const group = () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join("");
  console.log(Array.from({ length: 4 }, group).join("-"));
')"
printf '%s\n' "$PAGE_PASSWORD" | /usr/local/sbin/openpiste-authenticator password

touch /opt/.atlas-firstboot-done
systemctl disable atlas-firstboot.service || true

echo "=== Atlas first-boot provisioning finished: $(date) ==="
echo ""
echo "  Atlas         : https://openpiste.local:3443"
echo "                  First install the certificate on the device where you log in:"
echo "                  http://openpiste.local:3001/install-cert.html"
echo "  Pairing page  : https://openpiste.local:3444"
echo "                  password: $PAGE_PASSWORD"
echo "                  Change it on the page, or with: sudo openpiste-authenticator password"
echo ""
echo "Only paired devices can send scores. For testing without pairing:"
echo "  sudo openpiste-authenticator access open"
echo ""
echo "Atlas's admin PIN is further up. To see both again:"
echo "  sudo grep -A5 'ADMIN CREDENTIALS\|Pairing page' $LOG"
