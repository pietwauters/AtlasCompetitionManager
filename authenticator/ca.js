'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's certificate authority, in-process with @peculiar/x509: the
// library writes and reads the certificate formats, Node's own crypto (OpenSSL
// inside Node) does the signing. Serial and CRL numbers and the revocations live in
// the authenticator_ca_counters and authenticator_revocations tables.
//
// The CA itself (ca.key, ca.crt) is made by scripts/generate-tls-cert.sh.
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const db     = require('./db');
const { TLS_DIR } = require('./config');

const CA_CERT = path.join(TLS_DIR, 'ca.crt');
const CA_KEY  = path.join(TLS_DIR, 'ca.key');
const CRL_FILE = path.join(TLS_DIR, 'ca.crl');
// OpenSSL's CA database, read once by importLegacyCaDb() and then left alone.
const LEGACY_CA_DB_DIR = path.join(TLS_DIR, 'ca-db');

const DAY = 86400000;
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const KEY_ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const FIRST_SERIAL = '1000'; // as OpenSSL's serial file started

const stmtGetCounter = db.prepare('SELECT value FROM authenticator_ca_counters WHERE name = ?');
const stmtSetCounter = db.prepare(`
  INSERT INTO authenticator_ca_counters (name, value) VALUES (?, ?)
  ON CONFLICT(name) DO UPDATE SET value = excluded.value
`);
const stmtCountCounters = db.prepare('SELECT COUNT(*) AS n FROM authenticator_ca_counters');
const stmtInsertRevocation = db.prepare(`
  INSERT OR IGNORE INTO authenticator_revocations (serial, revoked_at, expires_at)
  VALUES (?, ?, ?)
`);
const stmtListRevocations = db.prepare(
  'SELECT serial, revoked_at, expires_at FROM authenticator_revocations ORDER BY serial'
);

// ── The library, loaded on first use ─────────────────────────────────────────
// Loaded lazily so that an unsupported Node version only stops provisioning,
// with a clear message, and never the CMS itself.
let x509 = null;
function lib() {
  if (x509) return x509;
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19))) {
    throw new Error(`The authenticator needs Node 20.19 or later (this is ${process.versions.node})`);
  }
  require('reflect-metadata'); // the library's dependency injection needs it, once
  x509 = require('@peculiar/x509');
  x509.cryptoProvider.set(crypto.webcrypto);
  return x509;
}

// ── PEM helpers ──────────────────────────────────────────────────────────────
const toPem = (der, label) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

async function exportPrivateKeyPem(key) {
  return toPem(await crypto.webcrypto.subtle.exportKey('pkcs8', key), 'PRIVATE KEY');
}

// The CA, read from disk each time: scripts/generate-tls-cert.sh --rotate-ca may
// replace it while this runs. Accepts PKCS#8 and SEC1 ("EC PRIVATE KEY") keys.
async function loadCa() {
  const X = lib();
  const caCertPem = fs.readFileSync(CA_CERT, 'utf8');
  const der = crypto.createPrivateKey(fs.readFileSync(CA_KEY)).export({ type: 'pkcs8', format: 'der' });
  const key = await crypto.webcrypto.subtle.importKey('pkcs8', der, KEY_ALG, false, ['sign']);
  return { cert: new X.X509Certificate(caCertPem), certPem: caCertPem, key };
}

// ── Counters and the one-time import of OpenSSL's CA database ────────────────
// Imports serial, crlnumber and the revoked entries of index.txt, so numbering
// continues and nothing revoked becomes trusted again. Runs once: afterwards the
// counters exist. Valid (V) entries need nothing: only revocations go on the CRL.
const importLegacyCaDb = db.transaction(() => {
  if (stmtCountCounters.get().n > 0) return;
  const read = (f) => {
    try { return fs.readFileSync(path.join(LEGACY_CA_DB_DIR, f), 'utf8'); } catch { return null; }
  };
  const serial = (read('serial') || '').trim();
  const crlNumber = (read('crlnumber') || '').trim();
  stmtSetCounter.run('next_serial', /^[0-9A-Fa-f]+$/.test(serial) ? serial.toUpperCase() : FIRST_SERIAL);
  if (/^[0-9A-Fa-f]+$/.test(crlNumber)) {
    // OpenSSL's file holds the number the next CRL gets; the table holds the last used.
    stmtSetCounter.run('crl_number', (BigInt('0x' + crlNumber) - 1n).toString(16).toUpperCase());
  }
  let imported = 0;
  for (const line of (read('index.txt') || '').split('\n')) {
    const [status, expiry, revokedAt, serialHex] = line.split('\t');
    if (status !== 'R' || !serialHex) continue;
    stmtInsertRevocation.run(serialHex.toUpperCase(), opensslDateToIso(revokedAt), opensslDateToIso(expiry));
    imported++;
  }
  if (serial) console.log(`[authenticator] imported OpenSSL's CA database: next serial ${serial}, ${imported} revocation(s)`);
});

// index.txt dates: YYMMDDHHMMSSZ (UTC). A revocation date may carry ",reason".
function opensslDateToIso(str) {
  const s = (str || '').split(',')[0];
  if (!/^\d{12}Z$/.test(s)) return new Date().toISOString();
  return new Date(`20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}T${s.slice(6, 8)}:${s.slice(8, 10)}:${s.slice(10, 12)}Z`).toISOString();
}

// Takes the next serial number (hex, upper case) and advances the counter, in one
// synchronous step, so two signings in flight never share a number.
const takeSerial = db.transaction(() => {
  importLegacyCaDb();
  const current = stmtGetCounter.get('next_serial').value;
  const next = (BigInt('0x' + current) + 1n).toString(16).toUpperCase().padStart(current.length, '0');
  stmtSetCounter.run('next_serial', next);
  return current;
});

const takeCrlNumber = db.transaction(() => {
  importLegacyCaDb();
  const row = stmtGetCounter.get('crl_number');
  const next = row ? BigInt('0x' + row.value) + 1n : 0x1000n;
  stmtSetCounter.run('crl_number', next.toString(16).toUpperCase());
  return next;
});

// ── CSRs and certificates ────────────────────────────────────────────────────
// Parses a CSR and checks its signature (proof that the requester holds the key).
// Throws on anything malformed. Only the public key is used afterwards.
async function verifyCsr(csrPem) {
  const csr = new (lib().Pkcs10CertificateRequest)(csrPem);
  if (!(await csr.verify())) throw new Error('CSR signature is invalid');
  return csr.publicKey;
}

// SHA-256 of the CA certificate's DER encoding, in lowercase hexadecimal (deployment.md §8).
function fingerprint() {
  return new crypto.X509Certificate(fs.readFileSync(CA_CERT)).fingerprint256.replace(/:/g, '').toLowerCase();
}

function publicKeyDer(publicKey) {
  return Buffer.from(publicKey.rawData);
}

const CLIENT_AUTH = '1.3.6.1.5.5.7.3.2';
const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

// Issues a client certificate, the component profile of deployment.md §12:
// O=OpenPiste, CN=<cn>, clientAuth, not a CA, ECDSA P-256 with SHA-256.
const issueClientCertificate = ({ cn, publicKey, days }) => issue({ cn, publicKey, days, usage: CLIENT_AUTH });

// A server certificate, for the authenticator's own web page. names: DNS names.
const issueServerCertificate = ({ names, publicKey, days }) =>
  issue({ cn: names[0], publicKey, days, usage: SERVER_AUTH, names });

async function issue({ cn, publicKey, days, usage, names }) {
  const X = lib();
  const ca = await loadCa();
  const serial = takeSerial();
  const cert = await X.X509CertificateGenerator.create({
    serialNumber: serial,
    subject: `O=OpenPiste, CN=${cn}`,
    issuer: ca.cert.subjectName, // not as text: that can change the encoding, see hasExactIssuer
    notBefore: new Date(Date.now() - 5 * 60000), // a little clock skew
    notAfter: new Date(Date.now() + days * DAY),
    publicKey,
    signingKey: ca.key,
    signingAlgorithm: ALG,
    extensions: [
      new X.BasicConstraintsExtension(false),
      new X.KeyUsagesExtension(X.KeyUsageFlags.digitalSignature, true),
      new X.ExtendedKeyUsageExtension([usage]),
      ...(names ? [new X.SubjectAlternativeNameExtension(names.map((value) => ({ type: 'dns', value })))] : []),
      await X.SubjectKeyIdentifierExtension.create(publicKey),
      await X.AuthorityKeyIdentifierExtension.create(ca.cert.publicKey),
    ],
  });
  return { certPem: cert.toString('pem'), caCertPem: ca.certPem, serial };
}

// A new P-256 key pair, for the CMS's own certificate (the key never leaves this machine).
async function generateKeyPair() {
  lib();
  return crypto.webcrypto.subtle.generateKey(KEY_ALG, true, ['sign', 'verify']);
}

// Whether the certificate names the CA with exactly the same bytes as the CA itself (RFC 5280
// §4.1.2.4). Chrome on Linux finds a CA by those: with a UTF8String in one and a
// PrintableString in the other, it doesn't trust the certificate.
function hasExactIssuer(certPem) {
  const X = lib();
  const issuer = Buffer.from(new X.X509Certificate(certPem).issuerName.toArrayBuffer());
  return issuer.equals(Buffer.from(new X.X509Certificate(fs.readFileSync(CA_CERT, 'utf8')).subjectName.toArrayBuffer()));
}

function certificateNotAfter(certPem) {
  return new (lib().X509Certificate)(certPem).notAfter;
}

// ── Revocation and the CRL ───────────────────────────────────────────────────
// Revocations are kept for good, also past the certificate's own expiry: with a clock that
// has gone back, an expired certificate is valid again and only the CRL still stops it.
function recordRevocation(serial, expiresAt) {
  importLegacyCaDb();
  stmtInsertRevocation.run(serial.toUpperCase(), new Date().toISOString(), new Date(expiresAt).toISOString());
}

// Writes data/tls/ca.crl from the revocations table. Calls are queued, so CRLs are
// written in the order of their numbers.
let crlQueue = Promise.resolve();
function writeCrl(validityDays) {
  const run = crlQueue.then(async () => {
    const X = lib();
    const ca = await loadCa();
    const number = takeCrlNumber();
    const crl = await X.X509CrlGenerator.create({
      issuer: ca.cert.subjectName, // not as text: that can change the encoding, see hasExactIssuer
      thisUpdate: new Date(Date.now() - 60000),
      nextUpdate: new Date(Date.now() + validityDays * DAY),
      signingKey: ca.key,
      signingAlgorithm: ALG,
      extensions: [crlNumberExtension(number), await X.AuthorityKeyIdentifierExtension.create(ca.cert.publicKey)],
      entries: stmtListRevocations.all().map((r) => ({
        serialNumber: r.serial, revocationDate: new Date(r.revoked_at),
      })),
    });
    // The library labels the PEM "BEGIN CRL"; OpenSSL (Mosquitto) needs "BEGIN X509 CRL".
    const tmp = `${CRL_FILE}.tmp`;
    fs.writeFileSync(tmp, toPem(crl.rawData, 'X509 CRL'));
    fs.renameSync(tmp, CRL_FILE); // never a half-written CRL for the push script
  });
  crlQueue = run.catch(() => {});
  return run;
}

// CRL number extension (2.5.29.20): a DER INTEGER; the library has no class for it.
function crlNumberExtension(n) {
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = Buffer.from(hex, 'hex');
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return new (lib().Extension)('2.5.29.20', false, Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]));
}

module.exports = {
  TLS_DIR, CA_KEY, CA_CERT, CRL_FILE,
  verifyCsr, publicKeyDer, issueClientCertificate, issueServerCertificate, generateKeyPair, exportPrivateKeyPem, certificateNotAfter, hasExactIssuer,
  recordRevocation, writeCrl, fingerprint,
};
