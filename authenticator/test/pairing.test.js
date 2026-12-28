'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const test   = require('node:test');
const assert = require('node:assert/strict');
const tls = require('tls');
const { X509Certificate } = require('crypto');
const { deployment, until, sleep } = require('./setup');

async function running(t) {
  const d = deployment(t);
  const data = await d.create();
  await d.startBroker();
  return { d, data, service: await d.startActive(data) };
}
const refused = (d, device) => d.connect(device).then((c) => { c.end(true); return false; }, () => true);

test('pairing a device', async (t) => {
  const { d, service } = await running(t);
  const box = await d.pair(service);

  await t.test('gives a certificate from this CA, with a name of its own', () => {
    assert.equal(box.answer.status, 'granted');
    const cert = new X509Certificate(box.cert);
    assert.ok(cert.verify(new X509Certificate(d.ca).publicKey));
    assert.match(cert.subject, /CN=apparatus-01/);
    assert.equal(box.answer.ca_cert.trim(), d.ca.toString().trim());
  });

  await t.test('and access to the broker for its role only', async () => {
    const seen = [];
    const listener = await d.connect();
    listener.on('message', (topic) => seen.push(topic));
    await listener.subscribeAsync('openpiste/#');
    const client = await d.connect(box);
    await client.publishAsync('openpiste/1/apparatus/clock', '{}', { qos: 1 });
    await client.publishAsync('openpiste/1/software/clock', '{}', { qos: 1 });
    await client.publishAsync('openpiste/_system/authenticator/response/x', '{}', { qos: 1 });
    await sleep(300);
    assert.deepEqual(seen.filter((x) => !x.endsWith('/connection')), ['openpiste/1/apparatus/clock']);
  });

  await t.test('without a certificate the broker refuses', async () => {
    const answer = await new Promise((resolve) => {
      const s = tls.connect({ port: d.port, host: 'localhost', ca: d.ca });
      s.on('error', (e) => resolve(e.message)).on('close', () => resolve('closed'));
      s.on('secureConnect', () => setTimeout(() => resolve('open'), 1500));
    });
    assert.notEqual(answer, 'open');
  });

  await t.test('the same request once more gets no second answer and no alert', async () => {
    assert.equal(await d.send(box.message, 800), null);
    assert.equal((await service.page('listReusedCodes')).length, 0);
  });

  await t.test('a used code from someone else is refused and reported', async () => {
    const other = await d.newRequest({ code: box.code, device_id: 'thief' });
    assert.equal((await d.send(other.message)).reason, 'invalid_or_expired_code');
    assert.equal((await service.page('listReusedCodes')).length, 1);
  });

  await t.test('pairing again replaces the certificate and keeps the name', async () => {
    const again = await d.pair(service);
    assert.match(new X509Certificate(again.cert).subject, /CN=apparatus-01/);
    const mine = (await service.page('listCertificates')).filter((c) => c.device_id === 'box');
    assert.deepEqual(mine.map((c) => !!c.revoked_at).sort(), [false, true]);
  });
});

test('requests that must fail', async (t) => {
  const { d, service } = await running(t);
  const { code } = await service.page('createTicket', 'apparatus', 'x');
  const send = async (fields) => d.send((await d.newRequest({ code, ...fields })).message);

  assert.equal((await send({ role: 'remote' })).reason, 'invalid_or_expired_code');
  assert.equal((await send({ role: 'software' })).reason, 'malformed_request');
  assert.equal((await send({ csr: 'nonsense' })).reason, 'signing_failed');
  assert.equal(await d.send((await d.newRequest({ code, device_id: 'a/b' })).message, 800), null);
  assert.equal((await send({})).status, 'granted', 'the code is still good after all that');
});

test('ten wrong codes cancel every open code', async (t) => {
  const { d, service } = await running(t);
  const { code } = await service.page('createTicket', 'apparatus', 'x');
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 10; i++) {
    assert.equal((await d.send((await d.newRequest({ code: wrong, device_id: `guess${i}` })).message)).status, 'denied');
  }
  assert.equal((await d.send((await d.newRequest({ code })).message)).reason, 'invalid_or_expired_code');
  assert.equal((await d.pair(service)).answer.status, 'granted', 'a new code works');
});

test('of two requests with one code, one is granted', async (t) => {
  const { d, service } = await running(t);
  const { code } = await service.page('createTicket', 'apparatus', 'x');
  const requests = await Promise.all(['one', 'two'].map((device_id) => d.newRequest({ code, device_id })));
  const answers = await Promise.all(requests.map((r) => d.send(r.message)));
  assert.deepEqual(answers.map((a) => a.status).sort(), ['denied', 'granted']);
});

test('revoking', async (t) => {
  const { d, data, service } = await running(t);
  const box = await d.pair(service);
  const other = await d.pair(service, { device_id: 'other' });
  (await d.connect(box)).end(true);

  const { id } = (await service.page('listCertificates')).find((c) => c.device_id === 'box');
  assert.equal((await service.page('revokeCertificate', id)).brokerError, null);
  await until('the broker refuses it', () => refused(d, box));
  (await d.connect(other)).end(true);

  // Its name is not given to another device before the broker has new rules.
  const next = await d.pair(service, { device_id: 'next' });
  assert.doesNotMatch(new X509Certificate(next.cert).subject, /CN=apparatus-01/);
  d.pushAcl(data);
  assert.ok(await refused(d, box));
});

test('no free place', async (t) => {
  const { d, data, service } = await running(t);
  const Database = require('better-sqlite3');
  const db = new Database(`${data}/authenticator.db`);
  db.prepare("UPDATE slots SET installed = 0 WHERE role = 'var'").run();
  db.close();
  const { code } = await service.page('createTicket', 'var', 'x');
  const { message } = await d.newRequest({ code, role: 'var' });
  assert.equal((await d.send(message)).reason, 'no_free_slot');
  d.pushAcl(data);
  assert.equal((await d.send(message)).status, 'granted', 'the code stayed valid');
});

test('user names and passwords for the e-scoresheet', async (t) => {
  const { d, service } = await running(t);
  const { id } = await service.page('assignCredential', 'Tablet');
  const { username, password } = await service.page('revealCredential', id);
  (await d.connect({ username, password })).end(true);
  await assert.rejects(d.connect({ username, password: `${password}x` }));
  const { url, qr } = await service.page('scoresheetLink', id);
  assert.ok(url.includes(`#u=${username}&p=`) && qr.startsWith('data:image/png'));
});
