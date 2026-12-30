#!/usr/bin/env bash
# scripts/install-node.sh — AtlasCompetitionManager
#
# Installs Node.js 24 from NodeSource when there is no Node, or one that no longer gets
# security updates. Used by install.sh and by `sudo bash update.sh`.
#
# After a change of version every native module (better-sqlite3) has to be installed again:
# the callers run `npm ci` for Atlas and `install-authenticator-service.sh --update` for the service.
#
# Never Debian's own nodejs/npm packages: they pull in a whole test and transpiler toolchain
# that Atlas never uses (seen on a Pi 4), and clash with NodeSource's.
set -euo pipefail

MIN=22       # the oldest version that is still supported
INSTALL=24   # supported until April 2028

major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if (( $(major) >= MIN )); then exit 0; fi

echo "==> Installing Node.js $INSTALL via NodeSource (now: $(node --version 2>/dev/null || echo none))"
export DEBIAN_FRONTEND=noninteractive
curl -fsSL "https://deb.nodesource.com/setup_$INSTALL.x" | bash -
apt-get install -y nodejs
hash -r
if (( $(major) < MIN )); then
  echo "!! That did not work, see above. In use: Node $(node --version 2>/dev/null || echo none) at $(command -v node || echo -)." >&2
  exit 1
fi
