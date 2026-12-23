'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's database handle. Step 1 of docs/authenticator-split-plan.md:
// for now this is Atlas's own database, and this file is the only place the
// authenticator reaches into the rest of Atlas. Step 2 replaces it with the
// authenticator's own database.
//
// Applies pending migrations first: scripts such as sync-mosquitto-tier-a.sh load
// the authenticator without starting Atlas, and its statements need the tables
// (049_authenticator_ca_state.sql right after an update, before Atlas restarts).
require('../db/migrator').migrate();
module.exports = require('../db');
