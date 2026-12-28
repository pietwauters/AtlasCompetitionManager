'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Command line for the installation scripts: node authenticator/cli.js <command> [folder]
// Runs as whoever owns the authenticator's data, never as root.
const Config = require('./config');
const Provisioning = require('./provisioning');
const Mosquitto = require('./broker/mosquitto');

const commands = {
  // acl.conf and passwd for the broker, in the given folder
  async 'broker-files'(dir) {
    const cn = Config.IS_SERVICE ? require('./identity').CN : Mosquitto.CMS_CN;
    const r = Mosquitto.writeFiles(dir, cn);
    console.log(`${r.credentials} Tier B credential(s), ${r.slots} slots, ${r.certificates} certificate(s) without a slot.`);
    if (!r.cmsHasCertificate) {
      console.error('WARNING: the CMS has no active certificate (software-cms): with this ACL the');
      console.error('  broker refuses its software/* messages.');
    }
  },
  // Once the broker has loaded the files in that folder
  async 'broker-files-installed'(dir) {
    console.log(`${Mosquitto.markInstalled(dir)} slots ready: pairing a device needs no further command.`);
  },
  async 'add-slots'(role, count) {
    console.log(`${role}: ${require('./slots').add(role, Number(count))} slots. The broker still has to get their rules.`);
  },
  // More user names and passwords, for devices that can't use a certificate
  async 'add-credentials'(count = '10') {
    const created = await require('./api').createPoolBatch(Number(count));
    const { free } = require('./pairing').poolStats();
    console.log(`${created.length} credentials added, ${free} available. The broker still has to get them.`);
  },
  async 'refresh-crl'() {
    await Provisioning.refreshCrl();
    console.log('CRL rewritten.');
  },
  // software-client.key and .crt for the CMS, in the given folder
  async 'issue-cms'(dir) {
    const { serial } = await Provisioning.issueCmsCertificate(dir);
    console.log(`Issued the CMS certificate (software-cms), serial ${serial}.`);
  },
  // The password of the web page, read from standard input
  async 'set-password'() {
    await require('./password').set(require('fs').readFileSync(0, 'utf8').replace(/\r?\n$/, ''));
    console.log('Password set. Everybody who was logged in has to log in again.');
  },
  // The service's own certificate, before its first start
  async identity() { await require('./identity').ensure(); },
};

const [, , name, ...args] = process.argv;
if (!Object.hasOwn(commands, name)) {
  console.error(`Usage: node authenticator/cli.js ${Object.keys(commands).join('|')} [folder | role count | count]`);
  process.exit(2);
}
commands[name](...args).catch((e) => { console.error(e.message); process.exit(1); });
