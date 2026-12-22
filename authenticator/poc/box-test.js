'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Real-box test for in-process signing (authenticator plan, step 2). Run through
// box-test.sh, which installs the library and checks the preconditions.
//
//   node box-test.js <path to @peculiar/x509> serve [minutes]
//     Answers Tier A requests in Atlas's place, with Atlas's own CA, tickets,
//     database and CA index: only the signing is done by the library instead of
//     `openssl`. Atlas must be stopped, or both would answer.
//   node box-test.js <path to @peculiar/x509> server-cert <out dir>
//     Writes a broker server certificate made by the library and signed by Atlas's
//     CA, for box-test.sh to install.
//   node box-test.js <path to @peculiar/x509> ca-make <dir>
//     Makes a new CA and a broker server certificate, both by the library, with no
//     openssl and nothing of Atlas's CA (scenario B of the PoC, for a real box).
//   node box-test.js <path to @peculiar/x509> ca-serve <dir> [minutes]
//     Answers one Tier A request with a certificate from that CA, on the test broker
//     box-test.sh starts. Uses its own ticket code; Atlas's database is not touched.
//
// Everything it issues is recorded exactly as authenticator/provisioning.js does, so
// the pairing page, the ACL script and revocation keep working afterwards.
const [, , LIB, MODE, ARG] = process.argv;
const path = require('path');
const fs = require('fs');
const os = require('os');
const nodeCrypto = require('crypto');
const { execFileSync } = require('child_process');
require(path.join(LIB, '..', '..', 'reflect-metadata'));
const x509 = require(LIB);
x509.cryptoProvider.set(nodeCrypto.webcrypto);
const subtle = nodeCrypto.webcrypto.subtle;

const ATLAS = path.join(__dirname, '..', '..');
const TLS_DIR = path.join(ATLAS, 'data', 'tls');
const CA_DB_DIR = path.join(TLS_DIR, 'ca-db');
const INDEX_FILE = path.join(CA_DB_DIR, 'index.txt');
const SERIAL_FILE = path.join(CA_DB_DIR, 'serial');
const CA_CERT = path.join(TLS_DIR, 'ca.crt');
const CA_KEY = path.join(TLS_DIR, 'ca.key');
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DAY = 86400000;
const CERT_DAYS = 400; // as provisioning.js
const ROLES = ['apparatus', 'scoresheet', 'remote', 'var'];
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const REQUEST_TOPIC = 'openpiste/_system/provision/request';
const RESPONSE_PREFIX = 'openpiste/_system/authenticator/response/';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function pemToDer(pem) {
  return Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
}
async function loadCa() {
  const caPem = fs.readFileSync(CA_CERT, 'utf8');
  // openssl writes the key as PKCS#8 ("BEGIN PRIVATE KEY"); convert an older
  // SEC1 key ("BEGIN EC PRIVATE KEY") the same way, so either works.
  const keyPem = execFileSync('openssl', ['pkey', '-in', CA_KEY], { stdio: 'pipe' }).toString();
  const key = await subtle.importKey('pkcs8', pemToDer(keyPem),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { caPem, cert: new x509.X509Certificate(caPem), key };
}
async function exportPkcs8Pem(key) {
  const der = Buffer.from(await subtle.exportKey('pkcs8', key));
  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}
// as provisioning.js: serial file and index.txt dates
function nextSerialHex() {
  const current = fs.readFileSync(SERIAL_FILE, 'utf8').trim();
  const next = (BigInt('0x' + current) + 1n).toString(16);
  fs.writeFileSync(SERIAL_FILE, next.padStart(current.length, '0') + '\n');
  return current;
}
function opensslDate(date) {
  return date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
}
function opensslShow(pem, args) {
  return execFileSync('openssl', ['x509', '-noout', ...args], { input: pem, stdio: 'pipe' }).toString().trim();
}

async function serve(minutes) {
  const db = require(path.join(ATLAS, 'authenticator', 'db'));
  const Provisioning = require(path.join(ATLAS, 'authenticator', 'provisioning'));
  const mqtt = require('mqtt');
  const ca = await loadCa();
  const stmtFindLiveByCode = db.prepare(`SELECT * FROM tier_a_tickets
    WHERE code = ? AND redeemed_at IS NULL AND expires_at > datetime('now')`);
  const stmtRedeem = db.prepare(`UPDATE tier_a_tickets SET redeemed_at = datetime('now') WHERE id = ?`);
  const stmtInsertCert = db.prepare(`INSERT INTO tier_a_certificates
    (serial, device_id, role, device_label, cert_pem) VALUES (@serial, @deviceId, @role, @deviceLabel, @certPem)`);
  const stmtOlder = db.prepare(`SELECT id FROM tier_a_certificates
    WHERE device_id = ? AND role = ? AND revoked_at IS NULL AND id != ?`);
  const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`).get()
             || db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
  if (!admin) throw new Error('no user in Atlas\'s database to create the ticket for');

  const ticket = Provisioning.createTicket('apparatus', 'box test (library signing)', admin.id);
  console.log(`\n  Ticket code for role apparatus:  ${ticket.code}   (valid ${ticket.ttlMinutes} minutes)\n`);

  const client = mqtt.connect('mqtts://localhost:8883', {
    key: fs.readFileSync(path.join(TLS_DIR, 'software-client.key')),
    cert: fs.readFileSync(path.join(TLS_DIR, 'software-client.crt')),
    ca: fs.readFileSync(CA_CERT),
    servername: 'localhost',
    clientId: 'atlas-box-test-' + nodeCrypto.randomBytes(3).toString('hex'),
    reconnectPeriod: 2000,
  });
  let seq = 0;
  const respond = (deviceId, body) => client.publish(RESPONSE_PREFIX + deviceId,
    JSON.stringify({ protocol: 'OPP2', version: '1.0', seq: ++seq, ts: Date.now(), ...body }),
    { qos: 1, retain: false });

  client.on('connect', () => {
    log('connected to the broker as software-cms; waiting for a request');
    client.subscribe(REQUEST_TOPIC, { qos: 1 });
  });
  client.on('error', (e) => log('MQTT error:', e.message));

  client.on('message', async (topic, raw) => {
    let p;
    try { p = JSON.parse(raw.toString()); } catch { return log('request is not JSON, ignored'); }
    const { code, role, device_id: deviceId, device_label: deviceLabel, csr } = p;
    if (!DEVICE_ID_RE.test(deviceId || '')) return log('request without a valid device_id, ignored');
    log(`request from ${deviceId}, role ${role}`);
    if (!code || !ROLES.includes(role) || !csr) return respond(deviceId, { status: 'denied', reason: 'malformed_request' });
    const t = stmtFindLiveByCode.get(code);
    if (!t || t.role !== role) {
      log('  denied: invalid or expired code');
      return respond(deviceId, { status: 'denied', reason: 'invalid_or_expired_code' });
    }
    try {
      const req = new x509.Pkcs10CertificateRequest(csr);
      if (!(await req.verify())) throw new Error('CSR signature invalid');
      const alg = req.publicKey.algorithm;
      log(`  PASS library parsed and verified the box's CSR (key ${alg.name} ${alg.namedCurve || ''}, subject "${req.subject}")`);

      const serial = nextSerialHex();
      const cn = `${role}-${deviceId}`;
      const cert = await x509.X509CertificateGenerator.create({
        serialNumber: serial, subject: `O=OpenPiste, CN=${cn}`, issuer: ca.cert.subject,
        notBefore: new Date(Date.now() - 60000), notAfter: new Date(Date.now() + CERT_DAYS * DAY),
        publicKey: req.publicKey, signingKey: ca.key, signingAlgorithm: ALG,
        extensions: [
          new x509.BasicConstraintsExtension(false),
          new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment),
          new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.2']),
          await x509.SubjectKeyIdentifierExtension.create(req.publicKey),
          await x509.AuthorityKeyIdentifierExtension.create(ca.cert.publicKey),
        ],
      });
      const certPem = cert.toString('pem');
      execFileSync('openssl', ['verify', '-CAfile', CA_CERT], { input: certPem, stdio: 'pipe' });
      log(`  PASS issued serial ${serial} for CN ${cn}; openssl verifies it against Atlas's CA`);
      log('       ' + opensslShow(certPem, ['-subject', '-dates', '-ext', 'extendedKeyUsage']).replace(/\n/g, '\n       '));

      // Record it exactly as provisioning.js: CA index, ticket, database, supersede.
      const expiry = opensslDate(new Date(Date.now() + CERT_DAYS * DAY));
      fs.appendFileSync(INDEX_FILE, `V\t${expiry}\t\t${serial}\tunknown\t/O=OpenPiste/CN=${cn}\n`);
      stmtRedeem.run(t.id);
      const { lastInsertRowid } = stmtInsertCert.run({ serial, deviceId, role,
        deviceLabel: deviceLabel || t.device_label || null, certPem });
      for (const row of stmtOlder.all(deviceId, role, lastInsertRowid)) {
        Provisioning.revokeCertificate(row.id);
        log(`  superseded and revoked the box's previous certificate (row ${row.id})`);
      }
      respond(deviceId, { status: 'granted', role, cert: certPem, ca_cert: ca.caPem });
      log('  granted. Next: run ./scripts/sync-mosquitto-scoresheet-acl.sh, then check the box publishes.');
      log('  (Ctrl-C to stop, or wait for another request.)');
    } catch (e) {
      log('  FAIL', e.message);
      respond(deviceId, { status: 'denied', reason: 'signing_failed' });
    }
  });
  setTimeout(() => { log(`stopping after ${minutes} minutes`); client.end(false, () => process.exit(0)); }, minutes * 60000);
}

async function serverCert(outDir) {
  const ca = await loadCa();
  const names = new Set(['openpiste.local', 'localhost', os.hostname(), `${os.hostname()}.local`]);
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
  const keys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: nodeCrypto.randomBytes(8).toString('hex').replace(/^[89a-f]/, '1'),
    subject: 'O=OpenPiste, CN=openpiste.local', issuer: ca.cert.subject,
    notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 825 * DAY),
    publicKey: keys.publicKey, signingKey: ca.key, signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(false),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment, true),
      new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1']),
      new x509.SubjectAlternativeNameExtension([
        ...[...names].map((value) => ({ type: 'dns', value })),
        ...[...ips].map((value) => ({ type: 'ip', value })),
      ]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(ca.cert.publicKey),
    ],
  });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'server.crt'), cert.toString('pem'));
  fs.writeFileSync(path.join(outDir, 'server.key'), await exportPkcs8Pem(keys.privateKey), { mode: 0o600 });
  console.log(`server certificate by the library: SAN ${[...names, ...ips].join(', ')}`);
}

// ── Scenario B on a real box: a CA made by the library ──────────────────────────
function sanList() {
  const names = new Set(['openpiste.local', 'localhost', os.hostname(), `${os.hostname()}.local`]);
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
  return [...[...names].map((value) => ({ type: 'dns', value })), ...[...ips].map((value) => ({ type: 'ip', value }))];
}
const randomSerial = () => nodeCrypto.randomBytes(8).toString('hex').replace(/^[89a-f]/, '1');

async function caMake(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const caKeys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const ca = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerial(), name: 'O=OpenPiste, CN=Box test CA (library)', keys: caKeys,
    notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 30 * DAY), signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create(caKeys.publicKey),
    ],
  });
  const srvKeys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const srv = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(), subject: 'O=OpenPiste, CN=openpiste.local', issuer: ca.subject,
    notBefore: new Date(Date.now() - DAY), notAfter: new Date(Date.now() + 30 * DAY),
    publicKey: srvKeys.publicKey, signingKey: caKeys.privateKey, signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(false),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.1']),
      new x509.SubjectAlternativeNameExtension(sanList()),
      await x509.SubjectKeyIdentifierExtension.create(srvKeys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(ca.publicKey),
    ],
  });
  fs.writeFileSync(path.join(dir, 'ca.crt'), ca.toString('pem'));
  fs.writeFileSync(path.join(dir, 'ca.key'), await exportPkcs8Pem(caKeys.privateKey), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'server.crt'), srv.toString('pem'));
  fs.writeFileSync(path.join(dir, 'server.key'), await exportPkcs8Pem(srvKeys.privateKey), { mode: 0o600 });
  const fp = nodeCrypto.createHash('sha256').update(Buffer.from(ca.rawData)).digest('hex');
  console.log(`library-made CA and server certificate in ${dir}\n  CA fingerprint ${fp}`);
}

async function caServe(dir, minutes) {
  const mqtt = require('mqtt');
  const caPem = fs.readFileSync(path.join(dir, 'ca.crt'), 'utf8');
  const caCert = new x509.X509Certificate(caPem);
  const caKey = await subtle.importKey('pkcs8', pemToDer(fs.readFileSync(path.join(dir, 'ca.key'), 'utf8')),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  let code = String(nodeCrypto.randomInt(0, 1000000)).padStart(6, '0');
  console.log(`\n  Ticket code for role apparatus:  ${code}   (for this test broker only)\n`);
  const client = mqtt.connect('mqtt://localhost:1883', {
    clientId: 'box-test-ca-' + nodeCrypto.randomBytes(3).toString('hex'), reconnectPeriod: 2000 });
  let seq = 0;
  const respond = (deviceId, body) => client.publish(RESPONSE_PREFIX + deviceId,
    JSON.stringify({ protocol: 'OPP2', version: '1.0', seq: ++seq, ts: Date.now(), ...body }), { qos: 1 });
  client.on('connect', () => { log('connected to the test broker; waiting for a request'); client.subscribe(REQUEST_TOPIC, { qos: 1 }); });
  client.on('error', (e) => log('MQTT error:', e.message));
  client.on('message', async (topic, raw) => {
    let p; try { p = JSON.parse(raw.toString()); } catch { return; }
    const { role, device_id: deviceId, csr } = p;
    if (!DEVICE_ID_RE.test(deviceId || '')) return;
    log(`request from ${deviceId}, role ${role}`);
    if (!code || p.code !== code || role !== 'apparatus' || !csr) {
      log('  denied: invalid code');
      return respond(deviceId, { status: 'denied', reason: 'invalid_or_expired_code' });
    }
    try {
      const req = new x509.Pkcs10CertificateRequest(csr);
      if (!(await req.verify())) throw new Error('CSR signature invalid');
      const cert = await x509.X509CertificateGenerator.create({
        serialNumber: randomSerial(), subject: `O=OpenPiste, CN=${role}-${deviceId}`, issuer: caCert.subject,
        notBefore: new Date(Date.now() - 60000), notAfter: new Date(Date.now() + 30 * DAY),
        publicKey: req.publicKey, signingKey: caKey, signingAlgorithm: ALG,
        extensions: [ // the component profile of deployment.md §12
          new x509.BasicConstraintsExtension(false),
          new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature),
          new x509.ExtendedKeyUsageExtension(['1.3.6.1.5.5.7.3.2']),
          await x509.SubjectKeyIdentifierExtension.create(req.publicKey),
          await x509.AuthorityKeyIdentifierExtension.create(caCert.publicKey),
        ],
      });
      code = null; // single use
      respond(deviceId, { status: 'granted', role, cert: cert.toString('pem'), ca_cert: caPem });
      log(`  PASS issued a certificate from the library-made CA for CN ${role}-${deviceId}; granted.`);
      log('  The box should now reconnect on port 8883 and verify the broker against this CA.');
      log('  Ctrl-C when done: the real broker is started again.');
    } catch (e) {
      log('  FAIL', e.message);
      respond(deviceId, { status: 'denied', reason: 'signing_failed' });
    }
  });
  setTimeout(() => { log(`stopping after ${minutes} minutes`); process.exit(0); }, minutes * 60000);
}

(MODE === 'serve' ? serve(Number(ARG) || 15)
  : MODE === 'server-cert' ? serverCert(ARG)
  : MODE === 'ca-make' ? caMake(ARG)
  : MODE === 'ca-serve' ? caServe(ARG, Number(process.argv[5]) || 20)
  : Promise.reject(new Error('mode must be serve, server-cert, ca-make or ca-serve')))
  .catch((e) => { console.error(e.message); process.exit(1); });
