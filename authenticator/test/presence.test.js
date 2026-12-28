'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const test   = require('node:test');
const assert = require('node:assert/strict');
const { X509Certificate } = require('crypto');
const fs = require('fs');
const { deployment, until, sleep } = require('./setup');

const TOPIC = 'openpiste/_system/authenticator/connection';

async function watched(t) {
  const d = deployment(t);
  const data = await d.create();
  await d.startBroker();
  d.mustCli(data, ['identity']);
  // With the authenticator's own certificate, which may write this topic.
  const watcher = await d.connect({
    key: fs.readFileSync(`${data}/tls/authenticator-client.key`), cert: fs.readFileSync(`${data}/tls/authenticator-client.crt`), reconnectPeriod: 200,
  });
  const messages = [];
  watcher.on('message', (topic, m) => { try { messages.push(JSON.parse(m)); } catch { /* rubbish */ } });
  await watcher.subscribeAsync(TOPIC);
  return {
    d, data, watcher, messages,
    last: () => messages.at(-1),
    put: (m) => watcher.publishAsync(TOPIC, typeof m === 'string' ? m : JSON.stringify(m), { qos: 1, retain: true }),
    fingerprint: new X509Certificate(d.ca).fingerprint256.replace(/:/g, '').toLowerCase(),
  };
}
const waits = (s) => until('it waits', async () => (await s.presence()).mode === 'standby');
const active = (s) => until('it is active', async () => (await s.presence()).mode === 'active');
const foreign = { protocol: 'OPP2', version: '1.0', seq: 4, online: true, software: 'Other', sw_version: '2', ca_fingerprint: 'ab' };

test('a copy waits until the original has gone', async (t) => {
  const { d, data, messages, last, fingerprint } = await watched(t);
  const a = await d.startActive(data);
  await until('it is announced', () => last()?.online);
  assert.equal(last().ca_fingerprint, fingerprint);
  assert.equal(last().protocol, 'OPP2');
  assert.deepEqual(last().provisioning_tiers, ['A', 'B']);

  const copy = d.copy(data, 'copy');
  let b = await d.start(copy);
  await waits(b);
  assert.equal((await b.presence()).other.sameCa, true);
  assert.equal((await a.presence()).mode, 'active');
  await assert.rejects(b.page('createTicket', 'apparatus', 'x'), /another authenticator/);
  await assert.rejects(b.page('pushCrl'), /another authenticator/);

  const before = messages.length;
  await b.stop('SIGKILL');
  await sleep(500);
  assert.equal(messages.length, before, 'the one that waits leaves no message');
  b = await d.start(copy);
  await waits(b);

  await a.stop();
  await until('it says offline', () => last().online === false);
  const again = await d.startActive(data); // as in an update
  await sleep(4500); // longer than the copy waits before it takes over
  assert.equal((await b.presence()).mode, 'standby');

  await again.stop('SIGKILL');
  await until('offline by its last will', () => last().online === false);
  await active(b);
  await until('announced', () => last().online);
});

test('another one appears later', async (t) => {
  const { d, data, last, put, fingerprint } = await watched(t);
  const a = await d.startActive(data);
  await until('announced', () => last()?.online);
  await put(foreign);
  await until('it warns', async () => (await a.presence()).other);
  assert.equal((await a.presence()).mode, 'active');
  assert.equal((await a.presence()).other.sameCa, false);
  await put({ online: false });
  await until('its own message is back', () => last().ca_fingerprint === fingerprint && last().online);
  assert.equal((await a.presence()).other, null);
});

test('messages that were left behind', async (t) => {
  const { d, data, last, put, fingerprint } = await watched(t);
  let a = await d.startActive(data);
  await until('announced', () => last()?.online);
  const mine = last();
  await a.stop();

  await put(mine); // a power cut
  a = await d.start(data);
  await active(a);
  await a.stop();

  await put(foreign);
  a = await d.start(data);
  await waits(a);
  await a.page('takeOver'); // the operator knows better
  await until('announced', () => last().ca_fingerprint === fingerprint);
  assert.equal((await a.presence()).mode, 'active');
  await a.stop();

  await put('rubbish');
  a = await d.start(data);
  await active(a);
});

test('the broker restarts', async (t) => {
  const { d, data, watcher, last } = await watched(t);
  const a = await d.startActive(data);
  await until('announced', () => last()?.online);
  d.broker.kill();
  await sleep(500);
  fs.rmSync(d.at('broker.pid'), { force: true });
  await d.startBroker();
  await until('connected again', () => a.log.match(/connected to/g).length === 2, 20000);
  await until('the watcher too', () => watcher.connected);
  await watcher.subscribeAsync(TOPIC);
  await until('announced', () => last().online);
});
