'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator: the provisioning authority of an OPP2 deployment (CA, ticket codes,
// Tier A certificates, Tier B credential pool, CRL). This is the embedded entry point,
// inside the CMS's process; server.js runs it as a service, which the CMS then reaches
// through client.js. Nothing here may depend on a particular CMS.
const api = require('./api');
const Provisioning = require('./provisioning');
const Pairing = require('./pairing');
const CrlRenewal = require('./crlRenewal');
const Page = require('./page');
const { REQUEST_TOPIC, handleProvisionRequest } = require('./mqttProvisioning');

module.exports = { api, Provisioning, Pairing, CrlRenewal, Page, REQUEST_TOPIC, handleProvisionRequest };
