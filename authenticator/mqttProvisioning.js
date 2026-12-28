'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Tier A (certificate-based) provisioning exchange, OpenPiste/protocols
// docs/deployment.md §8. Handles the two reserved, non-piste-scoped topics —
// openpiste/_system/provision/request and
// openpiste/_system/authenticator/response/{device_id} — which don't fit the normal
// openpiste/{piste}/{publisher}/{type} shape lib/opp2Client.js's handleMessage
// otherwise assumes, so this is wired in as a special case before that parsing runs.
//
// The authenticator does not use the CMS's MQTT client directly: the caller passes a
// publishResponse(topic, body) function that adds the common OPP2 fields and
// publishes (QoS 1, not retained). See lib/opp2Client.js.
const Provisioning = require('./provisioning');

const ROLES = ['apparatus', 'scoresheet', 'remote', 'var'];
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Reserved topics of the deployment (deployment.md §3). RESPONSE_PREFIX is under the
// authenticator's own namespace: the broker lets only its identity write there
// (scripts/sync-mosquitto-scoresheet-acl.sh).
const REQUEST_TOPIC   = 'openpiste/_system/provision/request';
const RESPONSE_PREFIX = 'openpiste/_system/authenticator/response/';

function respond(publishResponse, deviceId, body) {
  // device_id has already been validated against DEVICE_ID_RE by the caller —
  // never build this topic from unvalidated input (it would otherwise let a
  // malicious request redirect the response to an arbitrary topic).
  publishResponse(RESPONSE_PREFIX + deviceId, body);
}

// Asynchronous (signing is), and never rejects: every error ends in a response or
// a log line, so the MQTT message handler needs no error handling of its own.
async function handleProvisionRequest(rawMessage, publishResponse) {
  let payload;
  try { payload = JSON.parse(rawMessage.toString()); }
  catch { return; }

  const { code, role, device_id: deviceId, device_label: deviceLabel, csr } = payload;

  // No safe topic to respond on without a valid device_id — log and drop rather
  // than guess.
  if (!DEVICE_ID_RE.test(deviceId || '')) {
    console.warn('[OPP2] Tier A provisioning request with missing/invalid device_id — dropped');
    return;
  }

  if (!code || !ROLES.includes(role) || !csr) {
    console.warn(`[OPP2] Tier A provisioning request from ${deviceId}: malformed request`);
    return respond(publishResponse, deviceId, { status: 'denied', reason: 'malformed_request' });
  }

  let result;
  try {
    result = await Provisioning.signCertificate({ code, role, deviceId, deviceLabel, csrPem: csr });
  } catch (err) {
    console.error(`[OPP2] Tier A provisioning error for ${deviceId}:`, err.message);
    // Includes a malformed CSR or one whose signature does not verify.
    return respond(publishResponse, deviceId, { status: 'denied', reason: 'signing_failed' });
  }

  // The answer to the first delivery is on its way: a refusal now could overtake it.
  if (result?.repeated) {
    console.log(`[OPP2] Tier A provisioning request from ${deviceId} received twice; ignored`);
    return;
  }

  if (!result) {
    console.log(`[OPP2] Tier A provisioning denied for ${deviceId} (role ${role}): invalid or expired code`);
    return respond(publishResponse, deviceId, { status: 'denied', reason: 'invalid_or_expired_code' });
  }

  if (result.noSlot) {
    console.warn(`[OPP2] Tier A provisioning denied for ${deviceId} (role ${role}): no free slot; see the pairing page`);
    return respond(publishResponse, deviceId, { status: 'denied', reason: 'no_free_slot' });
  }

  console.log(`[OPP2] Tier A provisioning granted for ${deviceId} (role ${role}, ${result.name}, serial ${result.serial})`);
  respond(publishResponse, deviceId, { status: 'granted', role, cert: result.certPem, ca_cert: result.caCertPem });
}

module.exports = { REQUEST_TOPIC, handleProvisionRequest };
