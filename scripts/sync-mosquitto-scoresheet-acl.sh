#!/usr/bin/env bash
# sync-mosquitto-scoresheet-acl.sh — regenerate Mosquitto's *entire* acl.conf (there's
# only one) from the authenticator's DB (data/authenticator/): Tier B (docs/security-provisioning-discussion.md §4.5,
# username/password) credentials AND Tier A (docs/level2.md §30.5, TLS client
# certificate) issued devices both live in this one file, since Mosquitto has only one
# acl_file — two independently-regenerating scripts would just clobber each other.
# scripts/sync-mosquitto-tier-a.sh is the companion script for the *other* half of Tier
# A (pushing ca.crl and the listener-8883 require_certificate/crlfile config), which
# doesn't touch acl.conf at all and so has no clobber risk with this one.
#
# Tier B: one username/password per device, all non-revoked pool entries valid at the
# broker regardless of whether they've been assigned to a device yet (assignment is
# pure Atlas-DB bookkeeping — see the authenticator's pairing.js's assignCredential — the broker
# doesn't distinguish "free" from "assigned", only "revoked" from "not revoked").
#
# Tier A: certificates authenticate via `use_identity_as_username true` on listener
# 8883 (see scripts/sync-mosquitto-tier-a.sh) — the cert's CN becomes the ACL username,
# same per-user stanza mechanism as Tier B, just no passwd_file entry needed.
#
# Also carries the one global write grant an as-yet-uncertified Tier A device needs to
# even start provisioning: openpiste/_system/provision/request (deployment.md §8) — must
# stay anonymous-writable, since a brand-new device has no credential yet by definition.
#
# Read access, and apparatus/remote/var publishing, stay exactly as open to anonymous
# connections as before — this only gates scoresheet/* (Tier B) and grants Tier A
# devices their own scoped read+write. Full per-piste scoping is still a real, separate
# follow-up (see docs/implementation-notes/mosquitto-security.md's "what this note
# doesn't cover").
#
# software is the one exception, as of 2026-07-15: it is NOT in the anonymous
# backward-compat block below. Only Atlas's own CMS ever publishes as software, and it
# now authenticates via its own Tier A client certificate (CN software-cms — see
# scripts/provision-cms-client-cert.sh) instead of connecting anonymously. Leaving
# software/# anonymously writable after that would have meant any other anonymous
# client on the network could spoof software/* messages the apparatus is
# spec-required to trust unconditionally (e.g. software/clock's running:false
# invariant) — closed once the CMS's own certificate was confirmed working over mTLS.
#
# Usage:
#   ./scripts/sync-mosquitto-scoresheet-acl.sh
#
# Safe to re-run — fully regenerates the passwd/ACL files from the authenticator's DB each time
# (not an incremental patch), so it's the same command whether you just topped up the
# Tier B pool, revoked a Tier B device, or added slots.
#
# Pairing a Tier A device needs no run of this script: the file already holds a rule for
# every slot (the authenticator's slots.js). More slots: node scripts/authenticator-cli.js add-slots
# apparatus 20, then this script.

# The files themselves are made by the authenticator's broker/mosquitto.js, the installation in
# /etc/mosquitto by its scripts/push-broker-files.sh. When the authenticator runs as its own
# service (docs/authenticator-step3-design.md) this only calls its control command.

set -euo pipefail

CTL=/usr/local/sbin/openpiste-authenticator
if [[ -x "$CTL" ]]; then exec sudo "$CTL" acl; fi

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWNER="$(stat -c %U "$DIR/server.js")"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# As the owner of the database, also when this script runs as root: SQLite would
# otherwise leave root-owned files next to it that Atlas cannot open.
CLI=(node "$DIR/scripts/authenticator-cli.js")
if [[ $EUID -eq 0 && "$OWNER" != root ]]; then
  chown "$OWNER" "$TMP"
  CLI=(sudo -u "$OWNER" "${CLI[@]}")
fi
"${CLI[@]}" broker-files "$TMP"
bash "$DIR/node_modules/openpiste-authenticator/scripts/push-broker-files.sh" "$TMP"
"${CLI[@]}" broker-files-installed "$TMP"

echo ""
echo "Done. This does not make listener 8883 require a certificate or check revocation:"
echo "that is ./scripts/sync-mosquitto-tier-a.sh (once, and again after every revocation)."
