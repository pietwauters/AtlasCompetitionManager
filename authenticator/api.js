'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// What the web page may ask of the authenticator, and nothing more: no access to the CA
// key, no arbitrary signing. A CMS gets only a few of these (client.js). All are async,
// and take and return plain JSON values.
const Provisioning = require('./provisioning');
const Pairing = require('./pairing');
const Slots = require('./slots');
const CrlRenewal = require('./crlRenewal');
const Standby = require('./standby');
const Access = require('./access');
const CA = require('./ca');
const Config = require('./config');
const Backup = require('./backup');

function checkActive() {
  if (Standby.reason()) throw new Error(`Not possible now: ${Standby.reason()}`);
}

const api = {
  // Tier A
  async createTicket(role, deviceLabel, createdBy) {
    checkActive();
    return Provisioning.createTicket(role, deviceLabel, createdBy);
  },
  async listTickets() { return Provisioning.listTickets(); },
  async listCertificates() { return Provisioning.listCertificates(); },
  // brokerError: null once the broker refuses the certificate, otherwise why not yet
  async revokeCertificate(id) {
    const cert = await Provisioning.revokeCertificate(id);
    if (cert) Provisioning.closeReusedCodeOf(cert.id);
    return cert && { ...cert, brokerError: await CrlRenewal.pushNow() };
  },
  async listReusedCodes() { return Provisioning.listReusedCodes(); },
  async closeReusedCode(ticketId) { return Provisioning.closeReusedCode(ticketId); },
  async slotStats() { return Slots.stats(); },
  async purgeRevokedCertificates() { return Provisioning.purgeRevokedCertificates(); },
  // For the operator to compare with what a device shows. null: no CA yet.
  async caFingerprint() {
    try { return CA.fingerprint(); } catch { return null; }
  },
  // Another authenticator on the same broker (presence.js), only as a service; and who may
  // write at the broker (access.js).
  async presence() { return { ...Standby.get(), access: Access.installed() }; },
  async takeOver() { require('./presence').takeOver(); return Standby.get(); },
  // Tier B
  async assignCredential(deviceLabel) { return Pairing.assignCredential(deviceLabel); },
  async listCredentials() { return Pairing.listCredentials(); },
  async revealCredential(id) { return Pairing.revealCredential(id); },
  // The e-scoresheet's address with its credential, as text and as a QR code (a data: URL).
  // In the fragment, which browsers don't send to any server.
  async scoresheetLink(id) {
    const cred = Pairing.revealCredential(id);
    if (!cred || !Config.SCORESHEET_URL) return null;
    const url = `${Config.SCORESHEET_URL}#u=${encodeURIComponent(cred.username)}&p=${encodeURIComponent(cred.password)}`;
    return { url, qr: await require('qrcode').toDataURL(url, { width: 220, margin: 2 }) };
  },
  async revokeCredential(id) { return Pairing.revokeCredential(id) || null; },
  async purgeRevokedCredentials() { return Pairing.purgeRevokedCredentials(); },
  async createPoolBatch(count) {
    if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('count must be 1 to 500');
    return Pairing.createPoolBatch(count);
  },
  async poolStats() { return Pairing.poolStats(); },
  // The backup (backup.js), made on the command line
  async backupStatus() { return Backup.status(); },
  // CRL
  async crlStatus() { return Provisioning.getCrlDeploymentStatus(); },
  async pushCrl() {
    checkActive();
    try {
      return await Provisioning.pushCrlToBroker();
    } catch (e) {
      // The push script's or sudo's own message ("a password is required") says more.
      throw new Error((e.stderr && e.stderr.toString().trim()) || e.message);
    }
  },
};

module.exports = api;
