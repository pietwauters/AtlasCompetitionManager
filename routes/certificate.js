'use strict';
// The page with the CA certificate, for a phone, tablet or computer that doesn't know it yet: open
// to everybody, also over http. It is the authenticator's. As a service, that serves it itself;
// embedded, Atlas does.
const express = require('express');
const path = require('path');
const { isService } = require('../lib/authenticatorPaths');
const { WEB_PORT, INSTALL_PORT } = require('openpiste-authenticator/config');

const router = express.Router();

if (isService) {
  router.get(['/install-cert.html', '/certificate'], (req, res) => {
    // Over https this browser trusts the CA already: stay there.
    if (req.secure) return res.redirect(`https://${req.hostname}:${WEB_PORT}/certificate/`);
    return res.redirect(`http://${req.hostname}:${INSTALL_PORT}/`);
  });
} else {
  const Install = require('openpiste-authenticator/install');
  const CA_FILE = path.join(__dirname, '..', 'data', 'tls', 'ca.crt');
  router.get('/install-cert.html', (req, res) => res.redirect('/certificate/'));
  router.use('/certificate', (req, res, next) => {
    // The page's own links are relative, so its address has to end in a slash.
    if (req.originalUrl.split('?')[0] === '/certificate') return res.redirect('/certificate/');
    return Install.handle(req.path, req, res, CA_FILE).catch(next);
  });
}

module.exports = router;
