'use strict';
// How Atlas reaches the authenticator, the package openpiste-authenticator
// (https://github.com/OpenPiste/authenticator):
//   AUTHENTICATOR=service   its own process and user, over a local socket. Set by
//                           scripts/install-authenticator-service.sh.
//   otherwise (embedded)    inside this process: development, Windows and macOS.
// In service mode nothing here may load its index.js: that would open (and
// create) an authenticator database in Atlas's own data folder. Its api then offers only
// what Atlas shows as a warning; the rest is on the authenticator's own page.
const { isService } = require('./authenticatorPaths');

const embedded  = isService ? null : require('openpiste-authenticator');
const api = isService
  ? require('openpiste-authenticator/client').connect(require('openpiste-authenticator/config').SOCKET)
  : embedded.api;

module.exports = { api, embedded, mode: isService ? 'service' : 'embedded' };
