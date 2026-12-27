'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const { execFileSync } = require('child_process'); // only for the sudo push script
const db     = require('./db');
const CA     = require('./ca');

const TICKET_TTL_MINUTES = 5;
const CERT_DAYS = 400; // deployment-scale per docs/level2.md §30.5, not the CA's own multi-year life

// The CRL's own nextUpdate window. A relying party (Mosquitto/OpenSSL) refuses to
// trust a CRL once this window has passed, regardless of whether anything on it
// changed — and this CRL is pushed to the broker by a manual/cron script, not
// fetched live, so a missed sync doesn't just risk a late-propagating revocation,
// it eventually rejects every Tier A certificate at once (confirmed the hard way,
// 2026-08-15: a CRL last synced 2026-07-14/15 went stale ~30 days later and broke
// mTLS broker-wide, including the CMS's own always-valid certificate). 180 days
// gives a wide safety margin for a manually-run sync; actual revocation
// propagation speed is governed entirely by how often sync-mosquitto-tier-a.sh
// runs, not by this window — see docs/implementation-notes/mosquitto-security.md.
const CRL_VALIDITY_DAYS = 180;
// How close to staleness before the CMS surfaces a warning (see getCrlDeploymentStatus).
const CRL_WARNING_DAYS = 14;

const TLS_DIR = CA.TLS_DIR;

const ROLES = ['apparatus', 'scoresheet', 'remote', 'var'];
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Where scripts/sync-mosquitto-tier-a.sh installs the CRL. Atlas's own process
// (running unprivileged) can never read this file's contents (root:mosquitto,
// 640) — but fs.stat only needs execute permission on the parent directory, which
// is world-readable, so its mtime is visible with no elevated access at all. That
// mtime is a faithful proxy for the CRL's own "Last Update" field, since the sync
// script always installs a freshly-copied file (never edits in place).
const DEPLOYED_CRL_PATH = '/etc/mosquitto/certs/ca.crl';

// The privileged tail of Tier A CRL sync (push, listener-conf rewrite, broker
// restart) — split into its own script (2026-08-24) precisely so it alone can be
// granted passwordless sudo, without also elevating pruneExpiredRevocations/
// refreshCrl below, which must keep running as the same unprivileged user that
// owns data/tls/. See pushCrlToBroker() and scripts/push-tier-a-crl.sh's header.
const PUSH_CRL_SCRIPT = path.join(__dirname, '..', 'scripts', 'push-tier-a-crl.sh');

const stmtInsertTicket = db.prepare(`
  INSERT INTO tier_a_tickets (code, role, device_label, created_by, expires_at)
  VALUES (@code, @role, @deviceLabel, @createdBy, datetime('now', @ttl))
`);
const stmtFindLiveByCode = db.prepare(`
  SELECT * FROM tier_a_tickets
  WHERE code = ? AND redeemed_at IS NULL AND expires_at > datetime('now')
`);
// Conditional, so that of two requests with the same code only one redeems it.
const stmtRedeemTicket = db.prepare(`
  UPDATE tier_a_tickets SET redeemed_at = datetime('now')
  WHERE id = ? AND redeemed_at IS NULL AND expires_at > datetime('now')
`);
const stmtListTickets = db.prepare(`
  SELECT id, code, role, device_label, created_at, expires_at, redeemed_at
  FROM tier_a_tickets ORDER BY created_at DESC LIMIT 50
`);

const stmtInsertCert = db.prepare(`
  INSERT INTO tier_a_certificates (serial, device_id, role, device_label, cert_pem)
  VALUES (@serial, @deviceId, @role, @deviceLabel, @certPem)
`);
const stmtFindCertById = db.prepare('SELECT * FROM tier_a_certificates WHERE id = ?');
const stmtListCerts = db.prepare(`
  SELECT id, serial, device_id, role, device_label, issued_at, revoked_at
  FROM tier_a_certificates ORDER BY issued_at DESC
`);
const stmtRevokeCertRow = db.prepare(`
  UPDATE tier_a_certificates SET revoked_at = datetime('now') WHERE id = ?
`);
const stmtFindActiveCertsForDevice = db.prepare(`
  SELECT id FROM tier_a_certificates
  WHERE device_id = ? AND role = ? AND revoked_at IS NULL AND id != ?
`);
const stmtPurgeRevokedCerts = db.prepare(`
  DELETE FROM tier_a_certificates WHERE revoked_at IS NOT NULL
`);
// upper(): serials written by the old openssl code could be lower-case hex.
const stmtDeleteCertBySerial = db.prepare(`
  DELETE FROM tier_a_certificates WHERE upper(serial) = ?
`);

function randomCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// CN is the authenticator's ({role}-{deviceId}) and maps directly to a Mosquitto
// `user <CN>` ACL stanza: the CSR's own subject is discarded, only its key is used.
// No ticket or ROLES check here: signCertificate gates external devices through a
// redeemed ticket, and issueCmsCertificate is the one caller allowed role 'software'.
function _issue({ role, deviceId, publicKey }) {
  return CA.issueClientCertificate({ cn: `${role}-${deviceId}`, publicKey, days: CERT_DAYS });
}

// Records a freshly-issued certificate and revokes whatever it supersedes. A
// device/CN can only ever hold one live certificate at a time (a fresh grant
// overwrites its own storage — NVS on the firmware side, data/tls/software-client.*
// for the CMS itself) — so any previous certificate for this exact device+role is
// now provably unused and should stop being trusted, not linger as a separate
// "active" row indefinitely. Re-provisioning/re-issuance is meant to supersede, not
// accumulate.
async function _recordAndSupersede({ serial, deviceId, role, deviceLabel, certPem }) {
  const { lastInsertRowid } = stmtInsertCert.run({ serial, deviceId, role, deviceLabel, certPem });
  for (const row of stmtFindActiveCertsForDevice.all(deviceId, role, lastInsertRowid)) {
    await Provisioning.revokeCertificate(row.id);
  }
}

const Provisioning = {
  // Operator side — mirrors authenticator/pairing.js's old ticket-code shape, scoped to a
  // single publisher role per docs/level2.md §30.5 ("role" field, never "software").
  // createdBy: who issues it, as a label (the CMS user's name).
  createTicket(role, deviceLabel, createdBy) {
    if (!ROLES.includes(role)) throw new Error(`Invalid role: ${role}`);
    let code;
    for (let attempt = 0; attempt < 10; attempt++) {
      code = randomCode();
      if (!stmtFindLiveByCode.get(code)) break;
    }
    const { lastInsertRowid } = stmtInsertTicket.run({
      code, role, deviceLabel: deviceLabel || null, createdBy: createdBy || null,
      ttl: `+${TICKET_TTL_MINUTES} minutes`,
    });
    return { id: lastInsertRowid, code, role, ttlMinutes: TICKET_TTL_MINUTES };
  },

  listTickets() {
    return stmtListTickets.all();
  },

  // Device side, via authenticator/mqttProvisioning.js — verifies the ticket and the
  // CSR, signs it with the authenticator's CA, and records the issuance. Resolves to
  // { certPem, caCertPem, serial }, or null if the ticket is invalid, expired or
  // already redeemed. Rejects if the CSR is malformed or its signature is invalid.
  async signCertificate({ code, role, deviceId, deviceLabel, csrPem }) {
    if (!ROLES.includes(role)) return null;
    if (!DEVICE_ID_RE.test(deviceId || '')) return null;
    const ticket = stmtFindLiveByCode.get(code);
    if (!ticket || ticket.role !== role) return null;

    // A malformed or tampered CSR is refused before the ticket is used up.
    const publicKey = await CA.verifyCsr(csrPem);
    if (stmtRedeemTicket.run(ticket.id).changes !== 1) return null; // redeemed meanwhile

    const { certPem, caCertPem, serial } = await _issue({ role, deviceId, publicKey });
    // The device itself never sends a label in practice (the firmware's
    // /provision form only asks for the ticket code and role) — fall back to
    // whatever the operator typed when issuing the ticket, since that's already
    // the meaningful name for this device and shouldn't need re-entering.
    const label = deviceLabel || ticket.device_label || null;
    await _recordAndSupersede({ serial, deviceId, role, deviceLabel: label, certPem });

    return { certPem, caCertPem, serial };
  },

  // Self-issuance for Atlas's own OPP2 client — the "shouldn't the CMS itself
  // authenticate to the broker" gap. Without it, lib/opp2Transport.js connects
  // anonymously and relies on the backward-compat anonymous
  // `topic write openpiste/+/software/#` grant, which also means any other
  // anonymous client on the network can spoof software/* messages the apparatus is
  // spec-required to trust unconditionally (e.g. software/clock's running:false
  // invariant). Unlike every other Tier A device, the CMS needs no ticket and no
  // CSR: the key pair is made here and its public key signed directly. CN is fixed
  // (software-cms): there is exactly one CMS per deployment. Writes the private key
  // and certificate to data/tls/software-client.{key,crt} (the key never touches
  // the DB, same as the CA's own key) and records the certificate in
  // tier_a_certificates for the same revocation machinery as every other one.
  // dir: where to write them (default: the CA's folder, which is Atlas's when embedded).
  async issueCmsCertificate(dir = TLS_DIR) {
    const keys = await CA.generateKeyPair();
    const { certPem, caCertPem, serial } = await _issue({
      role: 'software', deviceId: 'cms', publicKey: keys.publicKey,
    });
    await _recordAndSupersede({
      serial, deviceId: 'cms', role: 'software', deviceLabel: 'Atlas CMS (self)', certPem,
    });
    fs.writeFileSync(path.join(dir, 'software-client.key'), await CA.exportPrivateKeyPem(keys.privateKey), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'software-client.crt'), certPem);
    return { certPem, caCertPem, serial };
  },

  listCertificates() {
    return stmtListCerts.all();
  },

  // Records the revocation for the CRL, marks the row revoked and rewrites ca.crl.
  // Actually cutting broker access still needs scripts/sync-mosquitto-tier-a.sh to
  // push the new CRL to Mosquitto — same two-step shape as Tier B revocation
  // (authenticator/pairing.js's revokeCredential + scripts/sync-mosquitto-scoresheet-acl.sh).
  async revokeCertificate(id) {
    const row = stmtFindCertById.get(id);
    if (!row || row.revoked_at) return row || null;
    CA.recordRevocation(row.serial, CA.certificateNotAfter(row.cert_pem));
    stmtRevokeCertRow.run(id);
    await CA.writeCrl(CRL_VALIDITY_DAYS);
    return stmtFindCertById.get(id);
  },

  // Removes revoked rows from Atlas's own operator-facing list only — deliberately
  // does NOT touch the revocations or regenerate the CRL, so a previously
  // revoked certificate stays revoked/untrusted at the broker forever, exactly as
  // it should (the CRL is made from authenticator_revocations, not from this table).
  // Purely a "stop showing me old clutter in pairing.html" cleanup,
  // not an un-revoke.
  purgeRevokedCertificates() {
    const { changes } = stmtPurgeRevokedCerts.run();
    return { purged: changes };
  },

  // A revoked certificate's CRL entry only needs to exist until the certificate's
  // own original expiry passes — after that, the TLS handshake already rejects it
  // for being expired regardless of CRL presence, so keeping the entry any longer
  // serves no security purpose, only unbounded growth (see
  // docs/implementation-notes/mosquitto-security.md's revocation-scaling note).
  // Drops those revocations, rewrites ca.crl to match, and drops the corresponding
  // certificate row if one is still present (it may already be gone via
  // purgeRevokedCertificates()). Called from scripts/sync-mosquitto-tier-a.sh, the
  // same script that already has to run after any revocation to push the CRL.
  async pruneExpiredRevocations() {
    const serials = CA.pruneExpiredRevocations(new Date());
    if (serials.length === 0) return { pruned: 0 };
    await CA.writeCrl(CRL_VALIDITY_DAYS);
    const deleteMany = db.transaction((list) => {
      for (const serial of list) stmtDeleteCertBySerial.run(serial);
    });
    deleteMany(serials);
    return { pruned: serials.length };
  },

  // Unconditionally rewrites data/tls/ca.crl with a fresh Last/Next Update, even if
  // nothing was revoked or pruned since the last run — scripts/sync-mosquitto-
  // tier-a.sh pushes a freshly-dated CRL on every routine run, since otherwise the
  // deployed CRL's nextUpdate never resets and it goes stale on schedule.
  async refreshCrl() {
    await CA.writeCrl(CRL_VALIDITY_DAYS);
  },

  // The admin.html "Refresh CRL now" button's server-side entry point — the
  // in-process equivalent of running scripts/sync-mosquitto-tier-a.sh by hand.
  // Deliberately calls pruneExpiredRevocations/refreshCrl directly (unprivileged,
  // correct data/tls/ ownership) rather than shelling out to the full CLI script,
  // then execs *only* the privileged tail via sudo. Requires a one-time sudoers
  // grant for PUSH_CRL_SCRIPT specifically (see docs/e-scoresheet-standalone-design.md
  // §3.3.1's "Key files" note / the deploy instructions this ships with) — without
  // it this throws with sudo's own "a password is required" on stderr, which the
  // caller should surface as-is rather than a generic 500.
  async pushCrlToBroker() {
    const { pruned } = await this.pruneExpiredRevocations();
    await this.refreshCrl();
    execFileSync('sudo', [PUSH_CRL_SCRIPT], { stdio: 'pipe' });
    return { pruned, ranAt: new Date().toISOString() };
  },

  // No-sudo staleness check for the CMS's own warning banner — see
  // DEPLOYED_CRL_PATH. Returns null if the broker/deployed CRL can't be statted
  // at all (e.g. Mosquitto not installed on this machine), which the caller
  // should treat as "unknown," not "stale."
  getCrlDeploymentStatus() {
    let stat;
    try {
      stat = fs.statSync(DEPLOYED_CRL_PATH);
    } catch {
      return null;
    }
    const lastSyncedAt = stat.mtime;
    const staleAt = new Date(lastSyncedAt.getTime() + CRL_VALIDITY_DAYS * 86400000);
    const daysRemaining = Math.floor((staleAt.getTime() - Date.now()) / 86400000);
    return {
      lastSyncedAt: lastSyncedAt.toISOString(),
      staleAt: staleAt.toISOString(),
      daysRemaining,
      isStale: daysRemaining <= 0,
      isWarning: daysRemaining <= CRL_WARNING_DAYS,
    };
  },
};

module.exports = Provisioning;
