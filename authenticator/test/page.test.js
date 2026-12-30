'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const test   = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const { deployment, PASSWORD } = require('./setup');
const x509 = require('@peculiar/x509');

async function running(t) {
  const d = deployment(t);
  const data = await d.create();
  await d.startBroker();
  return { d, data, service: await d.startActive(data) };
}

test('login', async (t) => {
  const { d, data, service } = await running(t);
  const list = (headers) => service.request('/api/listTickets', [], { headers });

  assert.equal((await service.login('wrong one')).status, 403);
  assert.equal((await service.login(PASSWORD, '')).status, 400, 'a name is needed');
  const me = await service.login();
  assert.match(me.headers['set-cookie'][0], /^__Host-authenticator=.{40,}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200$/);
  assert.equal((await list({ cookie: me.cookie })).status, 200);
  assert.equal((await list({})).status, 401);
  assert.equal((await list({ cookie: '__Host-authenticator=xx' })).status, 401);
  for (const f of ['authenticator.db', 'authenticator.db-wal']) {
    if (fs.existsSync(`${data}/${f}`)) assert.ok(!fs.readFileSync(`${data}/${f}`).includes(PASSWORD));
  }

  await t.test('other sites and forms are refused', async () => {
    assert.equal((await list({ cookie: me.cookie, origin: 'https://evil.example' })).status, 403);
    assert.equal((await list({ cookie: me.cookie, 'content-type': 'text/plain' })).status, 400);
    assert.equal((await list({ cookie: me.cookie, origin: `https://localhost:${service.webPort}` })).status, 200);
  });

  await t.test('only known functions with plain values, under the name of the login', async () => {
    const call = (method, args) => service.request(`/api/${method}`, args, { headers: { cookie: me.cookie } });
    assert.equal((await call('constructor', [])).status, 404);
    assert.equal((await call('createTicket', [{ x: 1 }])).status, 400);
    assert.equal((await call('createTicket', ['apparatus', 'P1', 'Somebody else'])).status, 200);
    const db = new (require('better-sqlite3'))(`${data}/authenticator.db`, { readonly: true });
    assert.equal(db.prepare('SELECT created_by FROM tier_a_tickets').pluck().get(), 'Operator');
    db.close();
  });

  await t.test('changing the password logs everybody else out', async () => {
    const other = await service.login();
    const change = (current, next) => service.request('/password', { current, next }, { headers: { cookie: me.cookie } });
    assert.equal((await change('wrong', 'another good one')).status, 403);
    assert.equal((await change(PASSWORD, 'short')).status, 400);
    const r = await change(PASSWORD, 'another good one');
    assert.equal(r.status, 200);
    const cookie = r.headers['set-cookie'][0].split(';')[0];
    assert.equal((await list({ cookie: other.cookie })).status, 401);
    assert.equal((await list({ cookie })).status, 200);
    await service.request('/logout', {}, { headers: { cookie } });
    assert.equal((await list({ cookie })).status, 401);
  });
  assert.equal(d.cli(data, ['set-password'], 'short').status, 1);
});

// Chrome on Linux compares these bytes, OpenSSL doesn't.
test('certificates and the CRL name the CA with exactly its own bytes', async (t) => {
  const d = deployment(t);
  const data = await d.create();
  const tls = (f) => `${data}/tls/${f}`;
  const ca = new x509.X509Certificate(fs.readFileSync(tls('ca.crt'), 'utf8'));
  const bytes = (name) => Buffer.from(name.toArrayBuffer()).toString('hex');
  const issuer = (f) => bytes(new x509.X509Certificate(fs.readFileSync(tls(f), 'utf8')).issuerName);

  // As made before 2026-12-30: correct for OpenSSL, but with the name in another encoding.
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const caKey = await crypto.subtle.importKey('pkcs8', x509.PemConverter.decodeFirst(cp.execFileSync('openssl', ['pkcs8', '-topk8', '-nocrypt', '-in', tls('ca.key')], { encoding: 'utf8' })), alg, false, ['sign']);
  const keys = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const old = await x509.X509CertificateGenerator.create({
    serialNumber: '7001', subject: 'O=OpenPiste, CN=openpiste.local', issuer: ca.subject, publicKey: keys.publicKey,
    notBefore: new Date(Date.now() - 1000), notAfter: new Date(Date.now() + 300 * 86400000), signingKey: caKey, signingAlgorithm: alg,
    extensions: [new x509.SubjectAlternativeNameExtension(['openpiste.local', 'localhost', os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`].map((value) => ({ type: 'dns', value })))],
  });
  fs.writeFileSync(tls('authenticator-web.crt'), old.toString('pem'));
  fs.writeFileSync(tls('authenticator-web.key'), x509.PemConverter.encode(await crypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY'));
  assert.notEqual(issuer('authenticator-web.crt'), bytes(ca.subjectName), 'the old way differs');

  await d.startBroker();
  const service = await d.startActive(data);
  for (const f of ['authenticator-web.crt', 'authenticator-client.crt']) assert.equal(issuer(f), bytes(ca.subjectName), f);
  const crl = Buffer.from(x509.PemConverter.decodeFirst(fs.readFileSync(tls('ca.crl'), 'utf8')));
  assert.ok(crl.includes(Buffer.from(bytes(ca.subjectName), 'hex')), 'CRL');

  const first = fs.readFileSync(tls('authenticator-web.crt'), 'utf8');
  await service.stop();
  await d.startActive(data); // the second start keeps it
  assert.equal(fs.readFileSync(tls('authenticator-web.crt'), 'utf8'), first);
});

test('guessing the password', async (t) => {
  const { service } = await running(t);
  const me = await service.login();
  const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => service.login(`guess number ${i}`)));
  assert.ok(guesses.every((g) => [403, 429].includes(g.status)));
  assert.ok(guesses.filter((g) => g.status === 403).length <= 10);
  for (let i = 0; i < 4; i++) await service.login(`another guess ${i}`);
  assert.equal((await service.login()).status, 429, 'also with the right one');
  assert.equal((await service.request('/api/listTickets', [], { headers: { cookie: me.cookie } })).status, 200);
});

test('what it serves', async (t) => {
  const { data, service } = await running(t);
  const get = (url) => service.request(url, undefined, { method: 'GET' });
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.doesNotMatch(page.text, /(src|href)="https?:/, 'nothing from another host');
  for (const url of ['/../server.js', '/%2e%2e/server.js', '/index.html/../../db.js', '/server.js']) {
    assert.equal((await get(url)).status, 404, url);
  }
  assert.equal((await service.request('/login', null, { raw: 'x'.repeat(70000) })).status, 400);

  const cert = cp.execFileSync('openssl', ['x509', '-noout', '-text', '-in', `${data}/tls/authenticator-web.crt`], { encoding: 'utf8' });
  assert.match(cert, /TLS Web Server Authentication/);
  assert.doesNotMatch(cert, /Client Auth/);
  assert.match(cert, /DNS:openpiste\.local/);
  for (const f of ['ca.key', 'authenticator-web.key', 'authenticator-client.key']) {
    assert.equal(fs.statSync(`${data}/tls/${f}`).mode & 0o77, 0, f);
  }
});

test('the socket offers the CMS only its warnings', async (t) => {
  const { data, service } = await running(t);
  assert.equal((await service.cms.presence()).mode, 'active');
  assert.ok('lastSyncedAt' in await service.cms.crlStatus());
  const ask = (method) => new Promise((resolve, reject) => {
    require('http').request({ socketPath: `${data}.sock`, path: `/${method}`, method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode); })
      .on('error', reject).end('[]');
  });
  for (const method of ['createTicket', 'listCertificates', 'revokeCertificate', 'revealCredential']) assert.equal(await ask(method), 404, method);
  assert.equal(fs.statSync(`${data}.sock`).mode & 0o7, 0);
});
