'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Proof of concept: in-process signing for the authenticator with @peculiar/x509.
// Usage: node poc.js <path to @peculiar/x509> <work dir> <A|B>   (run.sh does it all)
//   A: CA made by openssl exactly as Atlas's generate-tls-cert.sh (existing installs);
//      the library only signs device certificates and the CRL.
//   B: no openssl at all: CA, broker server certificate, device certificates, CRL.
// The device key + CSR always come from openssl (stand-in for the ESP32's mbedtls).
const [, , LIB, WORK, MODE] = process.argv;
require(require('path').join(LIB, '..', '..', 'reflect-metadata'));
const x509 = require(LIB);
const nodeCrypto = require('crypto');
const fs = require('fs'); const path = require('path');
const { execFileSync } = require('child_process');
x509.cryptoProvider.set(nodeCrypto.webcrypto);
const subtle = nodeCrypto.webcrypto.subtle;
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const P = (f) => path.join(WORK, f);
const sh = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe' }).toString();
const DAY = 86400000;

function pemToDer(pem) {
  return Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
}
async function importPkcs8Pem(pem) {
  return subtle.importKey('pkcs8', pemToDer(pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
async function exportPkcs8Pem(key) {
  const der = Buffer.from(await subtle.exportKey('pkcs8', key));
  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}
// CRL number extension (2.5.29.20): DER INTEGER, built by hand (no class in the library).
function crlNumberExt(n) {
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  let bytes = Buffer.from(hex, 'hex'); if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return new x509.Extension('2.5.29.20', false, Buffer.concat([Buffer.from([0x02, bytes.length]), bytes]));
}

async function main() {
  fs.mkdirSync(WORK, { recursive: true });
  let caCert, caKey;
  if (MODE === 'A') {
    sh('openssl', ['req', '-x509', '-new', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-keyout', P('ca.key'), '-out', P('ca.crt'), '-days', '3650', '-subj', '/O=OpenPiste/CN=Atlas Local CA',
      '-addext', 'basicConstraints=critical,CA:true', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    // broker server certificate, as generate-tls-cert.sh makes it
    sh('openssl', ['req', '-new', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-keyout', P('server.key'), '-out', P('server.csr'), '-subj', '/O=OpenPiste/CN=localhost']);
    fs.writeFileSync(P('server.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
    sh('openssl', ['x509', '-req', '-in', P('server.csr'), '-CA', P('ca.crt'), '-CAkey', P('ca.key'),
      '-CAcreateserial', '-out', P('server.crt'), '-days', '400', '-extfile', P('server.ext')]);
    caCert = new x509.X509Certificate(fs.readFileSync(P('ca.crt'), 'utf8'));
    caKey = await importPkcs8Pem(fs.readFileSync(P('ca.key'), 'utf8'));
  } else {
    const caKeys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    caCert = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '01', name: 'O=OpenPiste, CN=OpenPiste Authenticator CA', keys: caKeys,
      notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 3650 * DAY), signingAlgorithm: ALG,
      extensions: [
        new x509.BasicConstraintsExtension(true, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(caKeys.publicKey),
      ],
    });
    caKey = caKeys.privateKey;
    fs.writeFileSync(P('ca.crt'), caCert.toString('pem'));
    fs.writeFileSync(P('ca.key'), await exportPkcs8Pem(caKeys.privateKey));
    // broker server certificate, by the library
    const srvKeys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const srv = await x509.X509CertificateGenerator.create({
      serialNumber: '02', subject: 'O=OpenPiste, CN=localhost', issuer: caCert.subject,
      notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 400 * DAY),
      publicKey: srvKeys.publicKey, signingKey: caKey, signingAlgorithm: ALG,
      extensions: [
        new x509.BasicConstraintsExtension(false),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1']),
        new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'localhost' }, { type: 'ip', value: '127.0.0.1' }]),
        await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey),
      ],
    });
    fs.writeFileSync(P('server.crt'), srv.toString('pem'));
    fs.writeFileSync(P('server.key'), await exportPkcs8Pem(srvKeys.privateKey));
  }

  // Two devices: box-1 stays valid, box-2 gets revoked.
  const issued = {};
  for (const [dev, serial] of [['box-1', '1000'], ['box-2', '1001']]) {
    sh('openssl', ['req', '-new', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-keyout', P(`${dev}.key`), '-out', P(`${dev}.csr`), '-subj', '/CN=ignored-by-the-authority']);
    const csr = new x509.Pkcs10CertificateRequest(fs.readFileSync(P(`${dev}.csr`), 'utf8'));
    if (!(await csr.verify())) throw new Error('CSR signature invalid');
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: serial, subject: `O=OpenPiste, CN=apparatus-${dev}`, issuer: caCert.subject,
      notBefore: new Date(Date.now() - 60000), notAfter: new Date(Date.now() + 400 * DAY),
      publicKey: csr.publicKey, signingKey: caKey, signingAlgorithm: ALG,
      extensions: [
        new x509.BasicConstraintsExtension(false),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment),
        new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.2']),
        await x509.SubjectKeyIdentifierExtension.create(csr.publicKey),
        await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey),
      ],
    });
    fs.writeFileSync(P(`${dev}.crt`), cert.toString('pem'));
    issued[dev] = cert;
  }

  // A tampered CSR must be refused.
  const good = fs.readFileSync(P('box-1.csr'), 'utf8');
  const der = pemToDer(good); der[der.length - 5] ^= 0xff;
  let tamperedOk;
  try { tamperedOk = await new x509.Pkcs10CertificateRequest(der).verify(); } catch { tamperedOk = false; }
  if (tamperedOk) throw new Error('a tampered CSR was accepted');
  console.log('ok    library: tampered CSR refused');

  const crl = await x509.X509CrlGenerator.create({
    issuer: caCert.subject, thisUpdate: new Date(Date.now() - 60000), nextUpdate: new Date(Date.now() + 180 * DAY),
    signingKey: caKey, signingAlgorithm: ALG,
    extensions: [crlNumberExt(4096), await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey)],
    entries: [{ serialNumber: issued['box-2'].serialNumber, revocationDate: new Date(), reason: x509.X509CrlReason.superseded }],
  });
  // The library labels its PEM 'BEGIN CRL'; OpenSSL and RFC 7468 need 'BEGIN X509 CRL'.
  const crlB64 = Buffer.from(crl.rawData).toString('base64').match(/.{1,64}/g).join('\n');
  fs.writeFileSync(P('ca.crl'), `-----BEGIN X509 CRL-----\n${crlB64}\n-----END X509 CRL-----\n`);
  console.log(`issued box-1 serial ${issued['box-1'].serialNumber}, box-2 serial ${issued['box-2'].serialNumber}; CRL written`);
}
main().catch((e) => { console.error(e); process.exit(1); });
