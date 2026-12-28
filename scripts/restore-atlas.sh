#!/usr/bin/env bash
# restore-atlas.sh — puts a backup of Atlas's database (admin page, or
# scripts/backup-atlas.js) in place of this machine's own, which is kept.
#
#   sudo bash scripts/restore-atlas.sh <file>
#
# On a new machine, restore the authenticator first: sudo openpiste-authenticator restore.
# Users and their PINs come from the backup too.
set -euo pipefail

FILE="${1:-}"
if [[ -z "$FILE" || ! -r "$FILE" ]]; then echo "Usage: sudo bash scripts/restore-atlas.sh <file>" >&2; exit 2; fi
FILE="$(realpath "$FILE")"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ATLAS_USER="$(stat -c %U "$DIR/server.js")"
cd "$DIR"

as_atlas() {
  if [[ "$(id -un)" == "$ATLAS_USER" ]]; then "$@"; else sudo -u "$ATLAS_USER" -H "$@"; fi
}

read -rp "This replaces all competitions, people and users in Atlas on this machine. Continue? [y/N] " ANSWER
if [[ "$ANSWER" != [yY] ]]; then echo "Nothing changed."; exit 1; fi

IN_PM2=0
if as_atlas pm2 describe atlas >/dev/null 2>&1; then
  IN_PM2=1
  as_atlas pm2 stop atlas >/dev/null
  trap 'as_atlas pm2 start atlas >/dev/null && echo "Atlas is running again."' EXIT
fi
as_atlas node scripts/restore-atlas.js < "$FILE"
if [[ $IN_PM2 == 0 ]]; then echo "Atlas is not in pm2 here: start it yourself."; fi
