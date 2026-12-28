'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Command line for the installation scripts: node authenticator/cli.js <command> [folder]
// Runs as whoever owns the authenticator's data, never as root.
// Each command loads what it needs: restore may not have the database open.
const fs = require('fs');
const Config = require('./config');
const { askPassword, askNewPassword } = require('./ask');

const commands = {
  // acl.conf and passwd for the broker, in the given folder
  async 'broker-files'(dir) {
    const Mosquitto = require('./broker/mosquitto');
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
    console.log(`${require('./broker/mosquitto').markInstalled(dir)} slots ready: pairing a device needs no further command.`);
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
    await require('./provisioning').refreshCrl();
    console.log('CRL rewritten.');
  },
  // software-client.key and .crt for the CMS, in the given folder
  async 'issue-cms'(dir) {
    const { serial } = await require('./provisioning').issueCmsCertificate(dir);
    console.log(`Issued the CMS certificate (software-cms), serial ${serial}.`);
  },
  // The password of the web page
  async 'set-password'() {
    await require('./password').set(await askNewPassword('New password (at least 10 characters): '));
    console.log('Password set. Everybody who was logged in has to log in again.');
  },
  // Everything of the authenticator, with the CA key, encrypted. File '-': standard output
  async backup(file) {
    if (!file) throw new Error('Which file?');
    const password = await askNewPassword('Password for this backup (at least 10 characters): ');
    await require('./backup').create(password, (data) => {
      const fd = file === '-' ? 1 : fs.openSync(file, 'wx', 0o600);
      for (let n = 0; n < data.length;) n += fs.writeSync(fd, data, n);
      if (fd !== 1) { fs.fsyncSync(fd); fs.closeSync(fd); }
    });
    console.error('Backup made. It holds the CA key: keep it and its password in separate places.');
  },
  // Not while the authenticator runs. The broker and the CMS then need new files:
  // openpiste-authenticator restore does all of it for the service.
  async restore(file) {
    const data = fs.readFileSync(file);
    console.log(`Backup of ${new Date(require('./backupFile').readHead(data).head.createdAt).toLocaleString()}`);
    const { kept } = await require('./restore').restore(data, await askPassword('Password of this backup: '));
    if (kept) console.log(`What was here before is kept in ${kept}`);
    console.log('Authenticator restored.');
    if (!Config.IS_SERVICE) {
      console.log('Then run, in this order: scripts/generate-tls-cert.sh, scripts/provision-cms-client-cert.sh,');
      console.log('scripts/install-broker-cert.sh, scripts/sync-mosquitto-tier-a.sh, and start Atlas.');
    }
  },
  // The service's own certificate, before its first start
  async identity() { await require('./identity').ensure(); },
};

const [, , name, ...args] = process.argv;
if (!Object.hasOwn(commands, name)) {
  console.error(`Usage: node authenticator/cli.js ${Object.keys(commands).join('|')} [folder | role count | count | file]`);
  process.exit(2);
}
commands[name](...args).catch((e) => { console.error(e.message); process.exit(1); });
