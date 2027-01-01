'use strict';
// Run from the project root: node scripts/issue-cms-certificate.js
//
// Idempotent issuance of Atlas's own Tier A broker client certificate — skips if
// one already exists, and refuses (rather than failing) if the local CA hasn't
// been generated yet. Shared by install.sh and update.sh so both stay in sync.
const fs = require('fs');
const path = require('path');

const tlsDir = path.join(__dirname, '..', 'data', 'tls');

if (fs.existsSync(path.join(tlsDir, 'software-client.crt'))) {
  console.log('CMS client certificate already provisioned, skipping.');
  process.exit(0);
}

if (fs.existsSync('/usr/local/sbin/openpiste-authenticator')) {
  console.log('The authenticator runs as a service: use sudo openpiste-authenticator issue-cms');
  process.exit(0);
}

if (fs.existsSync(path.join(tlsDir, 'only-for-https'))) {
  console.log('The broker does not know our CA yet: Atlas connects without a certificate. Run');
  console.log('./scripts/install-broker-cert.sh on the broker\'s machine, then');
  console.log('./scripts/provision-cms-client-cert.sh here.');
  process.exit(0);
}

if (!fs.existsSync(path.join(tlsDir, 'ca.key')) || !fs.existsSync(path.join(tlsDir, 'ca.crt'))) {
  console.log('No local CA yet — run ./scripts/generate-tls-cert.sh, then re-run this');
  console.log('step manually: ./scripts/provision-cms-client-cert.sh');
  process.exit(0);
}

require('../lib/authenticatorPaths');
const { Provisioning } = require('openpiste-authenticator');
Provisioning.issueCmsCertificate().then(({ serial }) => {
  console.log(`Issued (serial ${serial}) — Atlas will use it automatically on next start,`);
  console.log('once it is pushed to the broker via scripts/sync-mosquitto-scoresheet-acl.sh.');
}).catch((e) => { console.error(e.message); process.exit(1); });
