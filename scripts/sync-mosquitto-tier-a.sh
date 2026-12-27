#!/usr/bin/env bash
# sync-mosquitto-tier-a.sh — the broker-listener half of Tier A provisioning
# (docs/level2.md §30.5), separate from scripts/sync-mosquitto-scoresheet-acl.sh
# because it edits a different file (mosquitto.conf's listener 8883 block) with no
# overlap/clobber risk between the two scripts.
#
# Does three things, all idempotent (safe to re-run):
#   1. Rewrites data/tls/ca.crl with a new validity period. Atlas also does this by
#      itself, at every start and weekly (authenticator/crlRenewal.js).
#   2. One-time listener config on 8883 (TLS, already exists): flips
#      require_certificate false -> true, adds use_identity_as_username true (so a
#      cert's CN becomes the ACL username — see sync-mosquitto-scoresheet-acl.sh's
#      per-device "user <CN>" stanzas) and crlfile (so a revoked certificate is
#      rejected at the TLS handshake). 9001/9002 (Tier B/anonymous) are untouched —
#      Tier A is additive on its own already-existing listener, not a breaking change.
#   3. Pushes the ACL and data/tls/ca.crl to the broker. Run this
#      again any time after authenticator/provisioning.js's revokeCertificate
#      regenerates the CRL — same "revoke is logical in the authenticator's DB until this runs"
#      two-step shape as Tier B (see scripts/sync-mosquitto-scoresheet-acl.sh's own
#      revoke note).
#
# Usage:
#   ./scripts/sync-mosquitto-tier-a.sh
#
# Expects data/tls/ca.crt to exist (scripts/generate-tls-cert.sh) and, once at least
# one device has been provisioned, data/tls/ca.crl (authenticator/provisioning.js creates
# it lazily on first issuance/revocation — an empty/no-revocations CRL is fine).
#
# 2026-08-24: step 2/3's privileged commands (CRL push, conf rewrite, restart) moved
# to scripts/push-tier-a-crl.sh, called at the end of this script — split out so the
# CMS's own admin.html "Refresh CRL now" button can grant passwordless sudo on just
# that privileged tail without also elevating step 1's unprivileged CRL regeneration
# (which must keep running as the same unprivileged user that owns data/tls/, or a
# sudo'd whole-script run would leave those files root-owned — see
# authenticator/provisioning.js's pushCrlToBroker() and push-tier-a-crl.sh's own header).
# No behavior change for this script's own plain/manual invocation.

set -euo pipefail

# The authenticator as its own service does all of this itself.
CTL=/usr/local/sbin/openpiste-authenticator
if [[ -x "$CTL" ]]; then exec sudo "$CTL" crl; fi

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TLS_DIR="$DIR/data/tls"

if [[ ! -f "$TLS_DIR/ca.crt" ]]; then
  echo "Missing $TLS_DIR/ca.crt — run ./scripts/generate-tls-cert.sh first." >&2
  exit 1
fi

echo "Refreshing CRL Last/Next Update (Atlas-DB only, no sudo)..."
node -e "require('$DIR/authenticator').Provisioning.refreshCrl().catch((e) => { console.error(e.message); process.exit(1); });"
# The ACL too: a reload doesn't disconnect a revoked device that is still connected, but
# without its rules it can no longer publish.
"$DIR/scripts/sync-mosquitto-scoresheet-acl.sh"
"$DIR/scripts/push-tier-a-crl.sh"

echo "A connection without a valid, unrevoked certificate should now be refused on 8883:"
echo "  openssl s_client -connect localhost:8883 -CAfile $TLS_DIR/ca.crt </dev/null"
