'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
const test   = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const { X509Certificate } = require('crypto');
const Database = require('better-sqlite3');
const { deployment } = require('./setup');

const SECRET = 'the backup password\n';

test('backup and restore', async (t) => {
  const d = deployment(t);
  const data = await d.create();
  await d.startBroker();
  let service = await d.startActive(data);
  const box = await d.pair(service);
  assert.equal((await service.page('backupStatus')).at, null);

  const file = d.at('backup');
  d.mustCli(data, ['backup', file], SECRET);
  assert.deepEqual((await service.page('backupStatus')).changed, 0);
  const contents = fs.readFileSync(file);
  assert.ok(!contents.includes('PRIVATE KEY') && !contents.includes('SQLite format'), 'encrypted');
  assert.equal(fs.statSync(file).mode & 0o77, 0);
  assert.notEqual(d.cli(data, ['backup', file], SECRET).status, 0, 'never overwrites');

  const late = await d.pair(service, { device_id: 'late' });
  assert.equal((await service.page('backupStatus')).changed, 1);
  assert.match(d.cli(data, ['restore', file], SECRET).stderr, /still running/);
  await service.stop();

  const other = d.at('other'); // a new machine
  fs.mkdirSync(other);
  assert.notEqual(d.cli(other, ['restore', file], 'another password\n').status, 0);
  const damaged = Buffer.from(contents);
  damaged[damaged.length - 20] ^= 1;
  fs.writeFileSync(d.at('damaged'), damaged);
  assert.notEqual(d.cli(other, ['restore', d.at('damaged')], SECRET).status, 0);
  assert.ok(!fs.existsSync(`${other}/authenticator.db`));

  d.mustCli(other, ['restore', file], SECRET);
  assert.deepEqual(fs.readFileSync(`${other}/tls/ca.key`), fs.readFileSync(`${data}/tls/ca.key`));
  d.mustCli(other, ['refresh-crl']);
  d.pushAcl(other);
  service = await d.startActive(other);
  (await d.connect(box)).end(true);
  assert.equal((await service.login()).status, 200, 'the page keeps its password');
  assert.deepEqual((await service.page('listCertificates')).filter((c) => c.role !== 'software').map((c) => c.device_id), ['box']);

  // The backup doesn't know the device that was paired after it: its certificate number may
  // not be used again. The first new one is that of the authenticator itself.
  const serial = (pem) => BigInt(`0x${new X509Certificate(pem).serialNumber}`);
  assert.ok(serial(fs.readFileSync(`${other}/tls/authenticator-client.crt`)) > serial(late.cert));
});

test('restoring over existing data keeps that', async (t) => {
  const d = deployment(t);
  const data = await d.create();
  d.mustCli(data, ['backup', d.at('backup')], SECRET);
  const r = d.mustCli(data, ['restore', d.at('backup')], SECRET);
  const kept = r.stdout.match(/kept in (.*)/)[1];
  assert.ok(fs.existsSync(`${kept}/authenticator.db`) && fs.existsSync(`${kept}/ca.key`));
});

test('an older version refuses the data of a newer one', async (t) => {
  const d = deployment(t);
  const data = await d.create();
  d.mustCli(data, ['backup', d.at('good')], SECRET);
  const db = new Database(`${data}/authenticator.db`);
  db.prepare("INSERT INTO schema_migrations (filename) VALUES ('999_future.sql')").run();
  db.close();
  const r = d.cli(data, ['refresh-crl']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /newer version/);
});

test('says so when it does not know where its data is', () => {
  const { AUTHENTICATOR_DATA_DIR: _, ...env } = process.env;
  const r = cp.spawnSync(process.execPath, ['cli.js', 'refresh-crl'], { cwd: `${__dirname}/..`, env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AUTHENTICATOR_DATA_DIR is not set/);
});
