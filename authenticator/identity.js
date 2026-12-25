'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's own MQTT identity as a service: a client certificate it issues to
// itself. Not in tier_a_certificates, so an operator cannot revoke it by accident.
const fs   = require('fs');
const path = require('path');
const { X509Certificate } = require('crypto');
const CA   = require('./ca');

const CN = 'authenticator';
const DAYS = 400;
const RENEW_BEFORE_DAYS = 60;
const KEY_FILE  = path.join(CA.TLS_DIR, 'authenticator-client.key');
const CERT_FILE = path.join(CA.TLS_DIR, 'authenticator-client.crt');

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function isUsable(certPem) {
  const cert = new X509Certificate(certPem);
  const ca = new X509Certificate(fs.readFileSync(CA.CA_CERT));
  return cert.verify(ca.publicKey) && Date.parse(cert.validTo) - Date.now() > RENEW_BEFORE_DAYS * 86400000;
}

// The stored certificate, or a new one when there is none, it nears its expiry, or the
// CA has been replaced.
async function ensure() {
  const key = read(KEY_FILE);
  const cert = read(CERT_FILE);
  if (key && cert && isUsable(cert)) return { key, cert };

  const pair = await CA.generateKeyPair();
  const issued = await CA.issueClientCertificate({ cn: CN, publicKey: pair.publicKey, days: DAYS });
  const newKey = await CA.exportPrivateKeyPem(pair.privateKey);
  fs.rmSync(CERT_FILE, { force: true }); // so a crash halfway never pairs an old certificate with a new key
  fs.writeFileSync(KEY_FILE, newKey, { mode: 0o600 });
  fs.writeFileSync(CERT_FILE, issued.certPem);
  console.log(`[authenticator] issued its own certificate (CN ${CN}, serial ${issued.serial})`);
  return { key: newKey, cert: issued.certPem };
}

module.exports = { CN, ensure };
