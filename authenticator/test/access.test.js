'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { deployment, until, ROOT } = require('./setup');

const CONNECTION = 'openpiste/_system/authenticator/connection';
const ONLINE = '{"online":true}';

test('only paired devices, or open', async (t) => {
  const d = deployment(t);
  const data = await d.create();
  await d.startBroker();
  let service = await d.startActive(data);

  const reader = await d.connect();
  const seen = {};
  reader.on('message', (topic, m) => { seen[topic] = m.toString(); });
  await reader.subscribeAsync('openpiste/#');
  const announced = () => JSON.parse(seen[CONNECTION] || '{}');
  const restart = async () => {
    const { seq } = announced();
    await service.stop();
    service = await d.startActive(data);
    await until('it is announced', () => announced().online && announced().seq > seq);
  };
  const choose = async (mode) => { d.mustCli(data, ['access', mode]); d.pushAcl(data); await restart(); };
  const box = await d.pair(service);
  const paired = await d.connect(box);
  const unpaired = await d.connect();
  let n = 0;
  // Does a message from this client arrive?
  const arrives = async (client, topic) => {
    const text = String(++n);
    await client.publishAsync(topic, text, { qos: 1 });
    return until('it arrives', () => seen[topic] === text, 1000).then(() => true, () => false);
  };

  await t.test('nobody chose: open, as before this choice existed', async () => {
    assert.equal(d.cli(data, ['access-chosen']).status, 1);
    assert.equal(d.mustCli(data, ['access']).stdout.trim(), 'open');
    await until('it is announced', () => announced().online);
    assert.equal('provisioning_tiers' in announced(), false);
    assert.equal((await service.presence()).access, 'open');
    for (const role of ['apparatus', 'remote', 'var']) assert.equal(await arrives(unpaired, `openpiste/9/${role}/x`), true, role);
    for (const role of ['software', 'scoresheet']) assert.equal(await arrives(unpaired, `openpiste/9/${role}/x`), false, role);
  });

  await t.test('only paired devices', async () => {
    await unpaired.publishAsync('openpiste/9/apparatus/connection', ONLINE, { qos: 1, retain: true });
    await paired.publishAsync('openpiste/7/apparatus/connection', ONLINE, { qos: 1, retain: true });
    assert.match(d.mustCli(data, ['set-offline']).stdout, /^2 device/);
    await until('they are offline', () => ['7', '9'].every((p) => seen[`openpiste/${p}/apparatus/connection`] === '{"online":false}'));

    d.mustCli(data, ['access', 'paired-only']);
    assert.equal(d.mustCli(data, ['access']).stdout.trim(), 'open', 'the broker does not have it yet');
    await restart();
    assert.equal('provisioning_tiers' in announced(), false, 'nor is it announced');

    await choose('paired-only');
    assert.deepEqual(announced().provisioning_tiers, ['A', 'B']);
    assert.equal((await service.presence()).access, 'paired-only');
    for (const role of ['apparatus', 'remote', 'var', 'x_ST37_AI', 'connection']) assert.equal(await arrives(unpaired, `openpiste/9/${role}/x`), false, role);
    assert.equal(await arrives(paired, 'openpiste/7/apparatus/x'), true);
    const later = await d.pair(service);
    assert.equal(await arrives(await d.connect(later), 'openpiste/8/apparatus/x'), true, 'pairing still works');
  });

  await t.test('a withdrawn device can\'t come back without its certificate', async () => {
    const [cert] = await service.page('listCertificates');
    await service.page('revokeCertificate', cert.id);
    assert.equal(await arrives(await d.connect(), 'openpiste/8/apparatus/x'), false);
  });

  await t.test('the choice stays, and can be undone', async () => {
    d.pushAcl(data); // as an update does
    await restart();
    assert.deepEqual(announced().provisioning_tiers, ['A', 'B']);
    await choose('open');
    assert.equal('provisioning_tiers' in announced(), false);
    assert.equal(await arrives(unpaired, 'openpiste/9/apparatus/x'), true, 'without connecting again');
    assert.equal(d.cli(data, ['access', 'something']).status, 1);
  });
});

test('who is connected without a name, from the log of Mosquitto', (t) => {
  const d = deployment(t);
  process.env.AUTHENTICATOR_DATA_DIR ??= d.dir;
  const { connectedWithoutName } = require(path.join(ROOT, 'broker', 'anonymous'));
  const log = fs.readFileSync(path.join(__dirname, 'mosquitto.log'), 'utf8');
  assert.deepEqual(connectedWithoutName(log), [
    { id: 'box one', address: '10.0.0.2' },
    { id: 'back again', address: '::1' },
    { id: 'evil?[2J', address: '10.0.0.6' },
  ]);
});
