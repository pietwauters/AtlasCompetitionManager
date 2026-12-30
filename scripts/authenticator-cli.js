'use strict';
// The command line of an authenticator that is part of Atlas:
//   node scripts/authenticator-cli.js add-credentials 10
// As a service it has its own command: sudo openpiste-authenticator.
const { isService } = require('../lib/authenticatorPaths');

if (isService) {
  console.error('The authenticator runs as a service: use sudo openpiste-authenticator');
  process.exit(1);
}
if (process.argv[2] === 'restore') {
  process.on('exit', (code) => {
    if (code) return;
    console.log('Then run, in this order: scripts/generate-tls-cert.sh, scripts/provision-cms-client-cert.sh,');
    console.log('scripts/install-broker-cert.sh, scripts/sync-mosquitto-tier-a.sh, and start Atlas.');
  });
}
require('openpiste-authenticator/cli');
