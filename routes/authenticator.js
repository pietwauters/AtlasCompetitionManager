'use strict';
const express = require('express');
const auth = require('../middleware/auth');
const { embedded } = require('../lib/authenticatorLink');
const { WEB_PORT } = require('openpiste-authenticator/config');

// The one address for pairing devices, /authenticator/. As a service the authenticator has
// its own page with its own login; embedded, Atlas serves that same page to a director.
const router = express.Router();

const ACL = './scripts/sync-mosquitto-scoresheet-acl.sh';
const COMMANDS = {
  access: 'sudo bash scripts/install-authenticator-service.sh && sudo openpiste-authenticator access paired-only',
  acl: ACL,
  addSlots: `node scripts/authenticator-cli.js add-slots ROLE 20 && ${ACL}`,
  addCredentials: `node scripts/authenticator-cli.js add-credentials 10 && ${ACL}`,
  backup: 'node scripts/authenticator-cli.js backup authenticator.backup',
  issueCms: './scripts/provision-cms-client-cert.sh',
  renewCa: 'node scripts/authenticator-cli.js renew-ca && bash scripts/install-broker-cert.sh',
  serverCert: 'bash scripts/generate-tls-cert.sh && bash scripts/install-broker-cert.sh',
};

if (embedded) {
  router.use(auth.require('director'), (req, res, next) => {
    // The page's own links are relative, so its address has to end in a slash.
    if (req.method === 'GET' && req.originalUrl.split('?')[0] === req.baseUrl) return res.redirect(`${req.baseUrl}/`);
    return embedded.Page.embedded(req, res, {
      operator: req.session.user.username, home: req.session.user.role === 'admin' ? '/admin.html' : '/', commands: COMMANDS,
    }).catch(next);
  });
} else {
  // Under the name this browser already uses for Atlas: it is the same machine.
  router.get('/', (req, res) => res.redirect(`https://${req.hostname}:${WEB_PORT}/`));
}

module.exports = router;
