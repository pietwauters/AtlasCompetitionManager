'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator: the provisioning authority of the deployment (CA, ticket
// codes, Tier A certificates, Tier B credential pool, CRL). See
// docs/authenticator-split-plan.md. This is the embedded entry point, inside the CMS's
// process; server.js runs it as a service, which the CMS then reaches through client.js.
//
// Licensed MIT, unlike the rest of Atlas (GPLv3), so it can move to its own
// repository. Nothing under authenticator/ may require Atlas code. Its data lives
// in its own database (authenticator/db.js); the only link left is the one-time
// import of that data from Atlas's data/atlas.db.
const api = require('./api');
const Provisioning = require('./provisioning');
const Pairing = require('./pairing');
const CrlRenewal = require('./crlRenewal');
const Page = require('./page');
const { REQUEST_TOPIC, handleProvisionRequest } = require('./mqttProvisioning');

module.exports = { api, Provisioning, Pairing, CrlRenewal, Page, REQUEST_TOPIC, handleProvisionRequest };
