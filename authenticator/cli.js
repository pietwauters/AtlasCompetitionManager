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
    console.log(`${r.credentials} Tier B credential(s), ${r.certificates} Tier A certificate(s).`);
    if (!r.cmsHasCertificate) {
      console.error('WARNING: the CMS has no active certificate (software-cms): with this ACL the');
      console.error('  broker refuses its software/* messages.');
    }
  },
  async 'refresh-crl'() {
    const { pruned } = await Provisioning.pruneExpiredRevocations();
    await Provisioning.refreshCrl();
    console.log(`CRL rewritten, ${pruned} expired entr${pruned === 1 ? 'y' : 'ies'} dropped.`);
  },
  // software-client.key and .crt for the CMS, in the given folder
  async 'issue-cms'(dir) {
    const { serial } = await Provisioning.issueCmsCertificate(dir);
    console.log(`Issued the CMS certificate (software-cms), serial ${serial}.`);
  },
  // The service's own certificate, before its first start
  async identity() { await require('./identity').ensure(); },
};

const [, , name, dir] = process.argv;
if (!Object.hasOwn(commands, name)) {
  console.error(`Usage: node authenticator/cli.js ${Object.keys(commands).join('|')} [folder]`);
  process.exit(2);
}
commands[name](dir).catch((e) => { console.error(e.message); process.exit(1); });
