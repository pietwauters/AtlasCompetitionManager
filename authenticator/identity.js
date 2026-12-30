'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The certificates the authenticator issues to itself as a service: a client certificate,
// its MQTT identity, and a server certificate for its web page. Not in
// tier_a_certificates, so an operator cannot revoke them by accident.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { X509Certificate } = require('crypto');
const CA   = require('./ca');

const CN = 'authenticator';
const RENEW_BEFORE_DAYS = 60;

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function isUsable(certPem, names) {
  const cert = new X509Certificate(certPem);
  const ca = new X509Certificate(fs.readFileSync(CA.CA_CERT));
  return cert.verify(ca.publicKey) && CA.hasExactIssuer(certPem) && names.every((n) => cert.checkHost(n))
    && Date.parse(cert.validTo) - Date.now() > RENEW_BEFORE_DAYS * 86400000;
}

// The stored certificate, or a new one when there is none, it nears its expiry, the CA has
// been replaced, it names the CA in another way (certificates from before 2026-12-30), or it
// lacks one of the names. issue(publicKey) signs the new one.
async function ensureFiles(base, issue, names = []) {
  const keyFile  = path.join(CA.TLS_DIR, `${base}.key`);
  const certFile = path.join(CA.TLS_DIR, `${base}.crt`);
  const key = read(keyFile);
  const cert = read(certFile);
  if (key && cert && isUsable(cert, names)) return { key, cert };

  const pair = await CA.generateKeyPair();
  const issued = await issue(pair.publicKey);
  const newKey = await CA.exportPrivateKeyPem(pair.privateKey);
  fs.rmSync(certFile, { force: true }); // so a crash halfway never pairs an old certificate with a new key
  fs.writeFileSync(keyFile, newKey, { mode: 0o600 });
  fs.writeFileSync(certFile, issued.certPem);
  console.log(`[authenticator] issued its own certificate (${base}, serial ${issued.serial})`);
  return { key: newKey, cert: issued.certPem };
}

const ensure = () => ensureFiles('authenticator-client',
  (publicKey) => CA.issueClientCertificate({ cn: CN, publicKey, days: 400 }));

// openpiste.local is the name of the broker machine in every OpenPiste deployment.
function ensureWeb() {
  const host = os.hostname().toLowerCase().replace(/\.local$/, '');
  const names = [...new Set(['openpiste.local', 'localhost', ...(/^[a-z0-9-]+$/.test(host) ? [host, `${host}.local`] : [])])];
  return ensureFiles('authenticator-web', (publicKey) => CA.issueServerCertificate({ names, publicKey, days: 398 }), names);
}

module.exports = { CN, ensure, ensureWeb };
