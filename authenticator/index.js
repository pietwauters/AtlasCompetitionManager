'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator: the provisioning authority of the deployment (CA, ticket
// codes, Tier A certificates, Tier B credential pool, CRL). See
// docs/authenticator-split-plan.md. Atlas uses it only through this file.
//
// Licensed MIT, unlike the rest of Atlas (GPLv3), so it can move to its own
// repository. Nothing under authenticator/ may require Atlas code, except
// authenticator/db.js until the authenticator has its own database.
const Provisioning = require('./provisioning');
const Pairing = require('./pairing');
const { REQUEST_TOPIC, handleProvisionRequest } = require('./mqttProvisioning');

module.exports = { Provisioning, Pairing, REQUEST_TOPIC, handleProvisionRequest };
