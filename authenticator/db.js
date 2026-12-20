'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's database handle. Step 1 of docs/authenticator-split-plan.md:
// for now this is Atlas's own database, and this file is the only place the
// authenticator reaches into the rest of Atlas. Step 2 replaces it with the
// authenticator's own database.
module.exports = require('../db');
