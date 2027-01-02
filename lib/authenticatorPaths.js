'use strict';
// Tells an authenticator that is part of Atlas where its data is: in Atlas's data/ folder.
// It has no default of its own (its config.js). Load this before any of its files.
const path = require('path');
require('./env');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');

const isService = process.env.AUTHENTICATOR === 'service';

if (!isService) {
  Object.assign(process.env, {
    AUTHENTICATOR_EMBEDDED: '1',
    AUTHENTICATOR_DATA_DIR: path.join(DATA, 'authenticator'),
    AUTHENTICATOR_TLS_DIR: path.join(DATA, 'tls'),
    AUTHENTICATOR_IMPORT_DB: path.join(DATA, 'atlas.db'),
    // Atlas's own: that is the path in the operator's sudo rule.
    AUTHENTICATOR_PUSH_CRL_SCRIPT: path.join(ROOT, 'scripts', 'push-tier-a-crl.sh'),
  });
  // For its QR codes: the page with the CA certificate (routes/certificate.js) and the e-scoresheet.
  process.env.AUTHENTICATOR_INSTALL_URL ??= `http://openpiste.local:${process.env.PORT || 3001}/certificate/`;
  process.env.AUTHENTICATOR_SCORESHEET_URL ??= `https://openpiste.local:${process.env.HTTPS_PORT || 3443}/escoresheet/`;
}

module.exports = { isService };
