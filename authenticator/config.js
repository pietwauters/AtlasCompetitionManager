'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Where the authenticator keeps its files and how it is reached. Everything that
// differs per installation or operating system comes from environment variables, so
// nothing else in authenticator/ holds a system path (docs/authenticator-step3-design.md).
// Without any variable: embedded in Atlas, with Atlas's own data/ folder.
const path = require('path');

const ATLAS_DATA = path.join(__dirname, '..', 'data');
const dataDir = process.env.AUTHENTICATOR_DATA_DIR;

module.exports = {
  DATA_DIR: dataDir || path.join(ATLAS_DATA, 'authenticator'),
  // The CA (ca.key, ca.crt, ca.crl), and as a service also its own MQTT certificate.
  TLS_DIR: dataDir ? path.join(dataDir, 'tls') : path.join(ATLAS_DATA, 'tls'),
  // Source of the one-time import (db.js). As a service there is none: the migration
  // script brings a database that has already been imported.
  ATLAS_DB_PATH: dataDir ? null : path.join(ATLAS_DATA, 'atlas.db'),
  // A Unix socket path, or a named pipe on Windows.
  SOCKET: process.env.AUTHENTICATOR_SOCKET || '/run/openpiste-authenticator/admin.sock',
  BROKER_URL: process.env.AUTHENTICATOR_BROKER_URL || 'mqtts://localhost:8883',
  // The authenticator's own page (webServer.js), only as a service.
  WEB_PORT: Number(process.env.AUTHENTICATOR_WEB_PORT) || 3444,
  // Where the e-scoresheet app is, for the QR code that opens it with its credential.
  // Default: Atlas on the same machine. Empty: no QR code.
  SCORESHEET_URL: process.env.AUTHENTICATOR_SCORESHEET_URL ?? 'https://openpiste.local:3443/escoresheet/',
  IS_SERVICE: !!dataDir,
};
