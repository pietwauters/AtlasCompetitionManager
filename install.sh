#!/usr/bin/env bash
# install.sh — AtlasCompetitionManager
#
# PURPOSE: Full deployment script for a fresh Raspberry Pi (or any Debian/Ubuntu Linux).
# Run as root or with sudo: sudo bash install.sh
#
# Prerequisites: git clone the repo first, then run this script from inside it.
#
# This script is the living record of every manual step required.
# Update it whenever a new dependency or setup step is added.
#
# Usage:
#   sudo bash install.sh
#
set -euo pipefail

APP_NAME="AtlasCompetitionManager"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_USER="${SUDO_USER:-$USER}"

echo "==> Installing $APP_NAME"
echo "    App dir : $APP_DIR"
echo "    App user: $APP_USER"

# ---------------------------------------------------------------------------
# 1. System packages
# ---------------------------------------------------------------------------
echo "==> Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  git \
  avahi-daemon \
  openssl \
  curl

bash "$APP_DIR/scripts/install-node.sh"

echo "    node: $(node --version)"
echo "    npm : $(npm --version)"

# ---------------------------------------------------------------------------
# 2. Install Node dependencies
# ---------------------------------------------------------------------------
# better-sqlite3 ships prebuilt binaries for linux-arm64/x64 (its own install
# script runs `prebuild-install || node-gyp rebuild`) — confirmed a prebuild
# exists for Node 24's ABI (v137) on both arches, so a plain `npm ci` normally
# needs no compiler at all. build-essential/python3 (node-gyp's toolchain) are
# therefore only installed on demand, if a prebuild wasn't available for this
# exact platform/Node combination — not unconditionally on every install.
echo "==> Installing Node.js dependencies"
cd "$APP_DIR"
if ! sudo -u "$APP_USER" npm ci --omit=dev; then
  echo "==> npm ci failed (likely no better-sqlite3 prebuild for this platform)"
  echo "    Installing build-essential + python3 so it can compile from source"
  apt-get install -y build-essential python3
  sudo -u "$APP_USER" npm ci --omit=dev
fi

# On an existing installation: the authenticator service has its own copy of the modules,
# which has to match the Node version too.
if [[ -x /usr/local/sbin/openpiste-authenticator ]]; then
  echo "==> Updating the authenticator service"
  bash "$APP_DIR/scripts/install-authenticator-service.sh" --update
fi

# ---------------------------------------------------------------------------
# 3. Create runtime data directory
# ---------------------------------------------------------------------------
echo "==> Creating data directory"
mkdir -p "$APP_DIR/data"
chown "$APP_USER":"$APP_USER" "$APP_DIR/data"

# ---------------------------------------------------------------------------
# 3b. Optionally set this machine's hostname to "openpiste" — CLAUDE.md's TLS/OPP2
#     design assumes devices reach this server as openpiste.local via mDNS
#     (avahi-daemon, installed in step 1, advertises <hostname>.local
#     automatically). Delegates to scripts/set-hostname.sh (asks first, backs up
#     the original — see that script for the idempotency/backup details) rather
#     than duplicating that logic here. Skipped if not an interactive terminal
#     (e.g. install.sh piped from curl) — run scripts/set-hostname.sh manually
#     afterward in that case.
# ---------------------------------------------------------------------------
if [[ -t 0 ]]; then
  bash "$APP_DIR/scripts/set-hostname.sh"
else
  echo "==> Skipping hostname prompt (not an interactive terminal)"
  echo "    Run ./scripts/set-hostname.sh later if you want this machine to be"
  echo "    reachable as openpiste.local."
fi

# ---------------------------------------------------------------------------
# 3c. Optionally provision Mosquitto's base listeners + chrony as a local NTP
#     server on this machine — see scripts/provision-broker.sh for the full
#     reasoning (asks first per listener/package, idempotent, backs up before
#     editing). Same "skip if not interactive" handling as the hostname step.
# ---------------------------------------------------------------------------
if [[ -t 0 ]]; then
  bash "$APP_DIR/scripts/provision-broker.sh"
else
  echo "==> Skipping broker/NTP prompts (not an interactive terminal)"
  echo "    Run ./scripts/provision-broker.sh later if this machine should host"
  echo "    the MQTT broker and/or a local NTP server."
fi

# ---------------------------------------------------------------------------
# 3d. The authenticator belongs next to the broker: it pairs the devices and decides who may
#     send scores. On a new installation with the broker on this machine, step 9b makes it a
#     service, with the CA and all certificates. An installation that already has its own CA
#     only gets a message at the end, because Atlas and the broker then stop for a moment.
#     ATLAS_SKIP_CERTIFICATE: the first boot of a Pi image does it itself.
# ---------------------------------------------------------------------------
INSTALL_SERVICE=false
if [[ -z "${ATLAS_SKIP_CERTIFICATE:-}" && ! -f "$APP_DIR/data/tls/ca.key" ]] \
   && bash "$APP_DIR/scripts/authenticator-missing.sh"; then
  INSTALL_SERVICE=true
fi

# ---------------------------------------------------------------------------
# 4. Initialise / migrate database (idempotent — safe to re-run)
# ---------------------------------------------------------------------------
echo "==> Initialising database"
sudo -u "$APP_USER" node -e "require('./db/migrator').migrate(); console.log('    DB ready.');" 2>&1

# ---------------------------------------------------------------------------
# 5. Create .env file from template if it does not already exist
# ---------------------------------------------------------------------------
echo "==> Checking .env"
if [ ! -f "$APP_DIR/.env" ]; then
  cat > "$APP_DIR/.env" << 'EOF'
# Atlas Competition Manager — environment variables

# Port to listen on. Default 3001 to avoid conflict with mqtt-web (3000).
# Change if another service already uses this port.
PORT=3001

# Signs the login cookies. install.sh replaces this value by a random one.
SESSION_SECRET=change-me-before-going-to-production
EOF
  chown "$APP_USER":"$APP_USER" "$APP_DIR/.env"
  echo "    Created .env"
else
  echo "    .env already exists, skipping"
fi
# Also on an existing installation: this value is public. Everybody logs in once more.
if grep -q '^SESSION_SECRET=change-me-before-going-to-production' "$APP_DIR/.env"; then
  sudo -u "$APP_USER" sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" "$APP_DIR/.env"
  echo "    New random SESSION_SECRET"
fi
chmod 600 "$APP_DIR/.env"

# ---------------------------------------------------------------------------
# 5a. The certificate for HTTPS: without it, others on the network can read the PINs
#     (docs/login-https-design.md). Only when there is none. As a service, the
#     authenticator makes it (step 9b).
# ---------------------------------------------------------------------------
if [[ ! -f "$APP_DIR/data/tls/server.crt" || ! -f "$APP_DIR/data/tls/server.key" ]] \
   && [[ $INSTALL_SERVICE == false && -z "${ATLAS_SKIP_CERTIFICATE:-}" && ! -x /usr/local/sbin/openpiste-authenticator ]]; then
  echo "==> Making the certificate for HTTPS"
  sudo -u "$APP_USER" bash "$APP_DIR/scripts/generate-tls-cert.sh" 2>&1 | sed 's/^/    /' \
    || echo "  !! No certificate, see above. Run scripts/generate-tls-cert.sh once that is solved."
  # Pages opened over HTTPS need the broker's encrypted ports. Ports that somebody already
  # made may have another certificate: those stay as they are.
  # Until the broker has it too, Atlas may not use this CA there: a broker that doesn't know
  # it would refuse Atlas. scripts/install-broker-cert.sh removes the mark.
  sudo -u "$APP_USER" touch "$APP_DIR/data/tls/only-for-https"
  if [[ -f "$APP_DIR/data/tls/server.crt" ]] && command -v mosquitto &>/dev/null; then
    if grep -rqsE '^listener (8883|9002)\b' /etc/mosquitto/mosquitto.conf /etc/mosquitto/conf.d; then
      echo "    The broker already has encrypted ports. To give them this certificate:"
      echo "      ./scripts/install-broker-cert.sh"
    else
      bash "$APP_DIR/scripts/install-broker-cert.sh" 2>&1 | sed 's/^/    /' \
        || echo "  !! Not installed in the broker, see above. Run scripts/install-broker-cert.sh once that is solved."
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 5b. Check the chosen port is not already in use
# ---------------------------------------------------------------------------
# ss (iproute2) ships as part of the base OS on any Debian/Raspberry Pi OS
# install, so it's the primary check with no package to install for it. lsof
# is a nice-to-have second opinion, not installed by default — only used here
# if it already happens to be present.
APP_PORT=$(grep -E '^PORT=' "$APP_DIR/.env" | cut -d= -f2 | tr -d ' ' || echo 3001)
if ss -tlnp 2>/dev/null | grep -q ":${APP_PORT} " || \
   { command -v lsof &>/dev/null && lsof -iTCP:"${APP_PORT}" -sTCP:LISTEN -t 2>/dev/null | grep -q .; }; then
  echo ""
  echo "  !! WARNING: port ${APP_PORT} is already in use on this machine."
  echo "     Edit $APP_DIR/.env and change PORT= before starting Atlas,"
  echo "     then run: pm2 restart atlas"
  echo ""
fi

# ---------------------------------------------------------------------------
# 6. Install PM2 globally (process manager)
# ---------------------------------------------------------------------------
echo "==> Installing PM2"
if ! command -v pm2 &>/dev/null; then
  npm install -g pm2
fi

# ---------------------------------------------------------------------------
# 7. Bootstrap admin account (only on first install — skipped if users exist)
# ---------------------------------------------------------------------------
echo "==> Bootstrapping admin account"
ADMIN_RESULT=$(sudo -u "$APP_USER" node -e "
  require('./db/migrator').migrate();
  const db = require('./db');
  const existing = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (existing > 0) { console.log('SKIP'); process.exit(0); }
  const User = require('./services/users');
  const { user, plainPin } = User.create({ username: 'admin', role: 'admin' });
  console.log('PIN:' + plainPin);
" 2>&1)

if echo "$ADMIN_RESULT" | grep -q "^SKIP"; then
  echo "    Admin account already exists, skipping."
elif echo "$ADMIN_RESULT" | grep -q "^PIN:"; then
  ADMIN_PIN=$(echo "$ADMIN_RESULT" | grep "^PIN:" | cut -d: -f2)
  echo ""
  echo "  ┌─────────────────────────────────────────────┐"
  echo "  │          ADMIN CREDENTIALS — SAVE NOW       │"
  echo "  │                                             │"
  echo "  │  Username : admin                           │"
  echo "  │  PIN      : $ADMIN_PIN                          │"
  echo "  │                                             │"
  echo "  │  You will be forced to change this PIN      │"
  echo "  │  on first login. It will NOT be shown again.│"
  echo "  └─────────────────────────────────────────────┘"
  echo ""
else
  echo "    Warning: could not create admin account: $ADMIN_RESULT"
fi

# ---------------------------------------------------------------------------
# 8. Scoresheet MQTT credential pool (first install only — skipped if any exist)
# ---------------------------------------------------------------------------
echo "==> Provisioning scoresheet MQTT credential pool"
sudo -u "$APP_USER" node "$APP_DIR/scripts/seed-credential-pool.js" 2>&1 | sed 's/^/    /'

# ---------------------------------------------------------------------------
# 9. Start Atlas, via PM2 as a systemd service. Only now: when Atlas and step 8 create the
#    authenticator's database at the same time, a slow USB stick keeps one of them waiting
#    too long, and the installation stops with SQLITE_BUSY (2026-12-31).
# ---------------------------------------------------------------------------
echo "==> Configuring PM2 startup for user $APP_USER"
HOME_DIR="$(eval echo ~"${APP_USER}")"
sudo mkdir -p "$HOME_DIR/.pm2"
sudo chown -R "$APP_USER":"$APP_USER" "$HOME_DIR/.pm2"

# Enable lingering for $APP_USER *before* starting PM2 — confirmed as a real
# bug on real hardware (2026-09-03), not theoretical. `sudo -u $APP_USER pm2
# start ...` below runs inside a transient login session (sudo/PAM); PM2
# daemonizes into the background but stays in that same session's cgroup, and
# without lingering, systemd-logind kills every process belonging to
# $APP_USER — including that just-detached PM2 daemon — once the session that
# spawned it ends. Symptom: `pm2 restart atlas` (or any later `pm2` command)
# finds no daemon at all and has to spawn a fresh, empty one. Lingering tells
# systemd-logind to keep the user's processes alive independent of any login
# session, which is the standard fix for exactly this "background service
# owned by a non-interactive user" pattern.
sudo loginctl enable-linger "$APP_USER"

# No "--" at the end and no hidden errors: pm2 7.1.4 refuses the first, and the second
# left a new Pi without Atlas while the installation said it had succeeded (2026-12-31).
if sudo -u "$APP_USER" pm2 describe atlas >/dev/null 2>&1; then
  sudo -u "$APP_USER" pm2 restart atlas
else
  sudo -u "$APP_USER" pm2 start "$APP_DIR/server.js" --name atlas --cwd "$APP_DIR"
fi

sudo -u "$APP_USER" pm2 save
sudo pm2 startup systemd -u "$APP_USER" --hp "$HOME_DIR"

# ---------------------------------------------------------------------------
# 9b. The authenticator as a service (step 3d). It asks who may send scores, and takes "only
#     paired devices" when there is nobody to answer.
# ---------------------------------------------------------------------------
if $INSTALL_SERVICE; then
  echo "==> Installing the authenticator: CA, certificates, broker access"
  if bash "$APP_DIR/scripts/install-authenticator-service.sh"; then
    if [[ -t 0 ]]; then
      echo ""
      echo "Choose a password for the pairing page:"
      /usr/local/sbin/openpiste-authenticator password \
        || echo "  !! No password yet. Run: sudo openpiste-authenticator password"
    fi
  else
    echo "  !! The authenticator is not installed, see above. Atlas works, but devices can't be"
    echo "     paired and nobody can log in from another computer. Once that is solved, run:"
    echo "       sudo bash scripts/install-authenticator-service.sh"
  fi
fi

# ---------------------------------------------------------------------------
# 10. CMS's own Tier A client certificate (Atlas authenticates to the broker
#     itself instead of connecting anonymously — see
#     openpiste-authenticator's issueCmsCertificate). Skipped if one already
#     exists so re-running install.sh (e.g. an upgrade) doesn't needlessly
#     reissue/supersede it. Needs the local CA (generate-tls-cert.sh) to
#     already exist — same prerequisite as the HTTPS listener, so an install
#     that's never generated TLS material at all just gets a printed
#     next-step instead of failing.
# ---------------------------------------------------------------------------
echo "==> Provisioning Atlas's own broker client certificate"
sudo -u "$APP_USER" node "$APP_DIR/scripts/issue-cms-certificate.js" 2>&1 | sed 's/^/    /'

# Pushing these to Mosquitto only makes sense if the broker is on this same
# host — see scripts/install-broker-cert.sh for the separate-hardware case,
# same reasoning applies here. Re-run is safe: the sync script fully
# regenerates the ACL/passwd files from the authenticator's DB each time (this also picks
# up the CMS certificate above, since it reads tier_a_certificates
# generically — no separate call needed for it).
if $INSTALL_SERVICE; then
  : # step 9b did all of this
elif command -v mosquitto &>/dev/null; then
  echo "==> Pushing scoresheet credentials to the local Mosquitto broker"
  bash "$APP_DIR/scripts/sync-mosquitto-scoresheet-acl.sh" \
    || echo "  !! Not pushed, see above. Run scripts/sync-mosquitto-scoresheet-acl.sh once that is solved."
  echo ""
  echo "  Note: this pushed ACL/password entries, but does NOT itself make listener"
  echo "  8883 require or check TLS client certificates (require_certificate,"
  echo "  use_identity_as_username, crlfile) — that's a separate, more invasive"
  echo "  listener config change (full mosquitto restart, not just a reload), left as"
  echo "  a deliberate manual step rather than silently flipped on every install:"
  echo "    ./scripts/sync-mosquitto-tier-a.sh"
  echo "  Until that's run, any Tier A certificate (including the CMS's own, above)"
  echo "  is issued and ACL-scoped but not yet enforced/usable at the broker."
else
  echo ""
  echo "  !! Mosquitto not found on this host — scoresheet MQTT credentials and any"
  echo "     CMS/Tier A certificate were generated in the authenticator's database but not"
  echo "     pushed to any broker yet. Once your broker is reachable (locally or on"
  echo "     separate hardware, per scripts/install-broker-cert.sh), run:"
  echo "       ./scripts/sync-mosquitto-scoresheet-acl.sh"
  echo "       ./scripts/sync-mosquitto-tier-a.sh"
  echo ""
  echo "     The authenticator, which pairs devices, belongs on the machine with the broker:"
  echo "       https://github.com/OpenPiste/authenticator"
  echo ""
fi

APP_PORT=$(grep -E '^PORT=' "$APP_DIR/.env" | cut -d= -f2 | tr -d ' ' || echo 3001)
echo ""
echo "========================================================"
echo " $APP_NAME installed successfully!"
echo " Access it at: http://$(hostname -I | awk '{print $1}'):${APP_PORT}"
if [[ -f "$APP_DIR/data/tls/server.crt" ]]; then
  HTTPS_PORT=$(grep -E '^HTTPS_PORT=' "$APP_DIR/.env" | cut -d= -f2 | tr -d ' ' || true)
  echo " Login     : https://openpiste.local:${HTTPS_PORT:-3443}/login.html"
  echo "             First install the certificate on the device where you log in:"
  echo "             http://$(hostname -I | awk '{print $1}'):${APP_PORT}/install-cert.html"
else
  echo " Login     : http://$(hostname -I | awk '{print $1}'):${APP_PORT}/login.html"
fi
if [[ -x /usr/local/sbin/openpiste-authenticator ]]; then
  echo " Pairing   : https://openpiste.local:3444"
fi
echo " Status : sudo -u $APP_USER pm2 status"
echo " Logs   : sudo -u $APP_USER pm2 logs atlas"
echo "========================================================"
if ! $INSTALL_SERVICE && [[ -z "${ATLAS_SKIP_CERTIFICATE:-}" ]]; then
  bash "$APP_DIR/scripts/authenticator-missing.sh" --explain || true
fi
