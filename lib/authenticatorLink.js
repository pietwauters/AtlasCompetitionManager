'use strict';
// How Atlas reaches the authenticator (docs/authenticator-step3-design.md):
//   AUTHENTICATOR=service   its own process and user, over a local socket. Set by
//                           scripts/install-authenticator-service.sh.
//   otherwise (embedded)    inside this process: development, Windows and macOS.
// In service mode nothing here may load authenticator/index.js: that would open (and
// create) an authenticator database in Atlas's own data folder. Its api then offers only
// what Atlas shows as a warning; the rest is on the authenticator's own page.
require('./env');

// For the QR code that opens the e-scoresheet, when embedded.
process.env.AUTHENTICATOR_SCORESHEET_URL ??= `https://openpiste.local:${process.env.HTTPS_PORT || 3443}/escoresheet/`;

const isService = process.env.AUTHENTICATOR === 'service';
const embedded  = isService ? null : require('../authenticator');
const api = isService
  ? require('../authenticator/client').connect(require('../authenticator/config').SOCKET)
  : embedded.api;

module.exports = { api, embedded, mode: isService ? 'service' : 'embedded' };
