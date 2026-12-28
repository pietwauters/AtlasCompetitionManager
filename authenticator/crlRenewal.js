'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Keeps the broker's CRL valid (OpenPiste/protocols docs/deployment.md §8): renewed at
// every start and then weekly. A broker with an expired CRL refuses every certificate.
// Started explicitly by the process that hosts the authenticator, never by requiring it:
// the command line tools load the same modules.
const Provisioning = require('./provisioning');
const Standby = require('./standby');

const CHECK_MS = 60 * 60 * 1000; // so a failed renewal is tried again within the hour
const RENEW_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

let timer = null;
let lastError = null;

// After a revocation: resolves to null, or to the reason why the broker doesn't know yet.
// The hourly check then tries again.
async function pushNow() {
  if (!Provisioning.getCrlDeploymentStatus()) return 'the revocation list has not been installed at the broker yet';
  await renew(true);
  return lastError;
}

async function renew(force) {
  if (Standby.reason()) { lastError = Standby.reason(); return; } // so it is renewed after taking over
  const status = Provisioning.getCrlDeploymentStatus();
  if (!status) return; // no CRL at the broker yet, or no broker here: installing does that
  const age = Date.now() - Date.parse(status.lastSyncedAt);
  // A negative age means the clock was ahead at the last renewal: that CRL may not be valid yet.
  if (!force && !lastError && age >= 0 && age < RENEW_AFTER_MS) return;
  try {
    await Provisioning.pushCrlToBroker();
    lastError = null;
    console.log('[authenticator] CRL renewed at the broker');
  } catch (e) {
    const message = (e.stderr && e.stderr.toString().trim()) || e.message;
    if (message !== lastError) console.error('[authenticator] cannot renew the CRL, trying again every hour:', message);
    lastError = message;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(() => { renew(false); }, CHECK_MS);
  timer.unref();
  renew(true);
}

module.exports = { start, pushNow };
