'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Where the authenticator keeps its files and how it is reached. Everything that
// differs per installation or operating system comes from environment variables, so
// nothing else here holds the path of an installation.
const path = require('path');

const { AUTHENTICATOR_DATA_DIR: dataDir, AUTHENTICATOR_TLS_DIR: tlsDir } = process.env;

// No default: a wrong folder would silently get a new, empty database. Not checked at
// load, because the CMS uses SOCKET and WEB_PORT without having the data.
function needDataDir() {
  if (!dataDir) throw new Error('AUTHENTICATOR_DATA_DIR is not set: where is the authenticator\'s data?');
  return dataDir;
}

module.exports = {
  get DATA_DIR() { return needDataDir(); },
  // The CA (ca.key, ca.crt, ca.crl), and as a service also its own certificates.
  get TLS_DIR() { return tlsDir || path.join(needDataDir(), 'tls'); },
  // Atlas only: its database, from which db.js once imports the data that was there.
  IMPORT_DB: process.env.AUTHENTICATOR_IMPORT_DB || null,
  // Installs the CRL in the broker, with sudo.
  PUSH_CRL_SCRIPT: process.env.AUTHENTICATOR_PUSH_CRL_SCRIPT || path.join(__dirname, 'scripts', 'push-tier-a-crl.sh'),
  // Where that script puts it.
  DEPLOYED_CRL: process.env.AUTHENTICATOR_DEPLOYED_CRL || '/etc/mosquitto/certs/ca.crl',
  // A Unix socket path, or a named pipe on Windows.
  SOCKET: process.env.AUTHENTICATOR_SOCKET || '/run/openpiste-authenticator/admin.sock',
  BROKER_URL: process.env.AUTHENTICATOR_BROKER_URL || 'mqtts://localhost:8883',
  // Where a client without a name can write in an open system (broker/anonymous.js).
  PLAIN_BROKER_URL: process.env.AUTHENTICATOR_PLAIN_BROKER_URL || 'mqtt://localhost:1883',
  // The authenticator's own page (webServer.js), only as a service.
  WEB_PORT: Number(process.env.AUTHENTICATOR_WEB_PORT) || 3444,
  // Where the e-scoresheet app is, for the QR code that opens it with its credential.
  // Default: a CMS that serves it on the same machine. Empty: no QR code.
  SCORESHEET_URL: process.env.AUTHENTICATOR_SCORESHEET_URL ?? 'https://openpiste.local:3443/escoresheet/',
  // Embedded: part of the CMS's own process, which sets this.
  IS_SERVICE: !process.env.AUTHENTICATOR_EMBEDDED,
};
