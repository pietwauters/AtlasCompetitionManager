'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator as its own service (docs/authenticator-step3-design.md): answers
// provisioning requests over MQTT under its own identity, and the CMS over the local
// socket. A plain foreground process: systemd, a Windows service wrapper or launchd
// starts it, picks the user it runs as and restarts it.
const Config = require('./config');
if (!Config.IS_SERVICE) {
  console.error('[authenticator] AUTHENTICATOR_DATA_DIR is not set: this is the service entry point.');
  process.exit(1);
}
const fs    = require('fs');
const CA    = require('./ca');
const Admin = require('./admin');
const Identity = require('./identity');
const Presence = require('./presence');
const WebServer = require('./webServer');
const CrlRenewal = require('./crlRenewal');
const { REQUEST_TOPIC, handleProvisionRequest } = require('./mqttProvisioning');

// Long enough to find another active authenticator first, which would then renew the CRL.
// Not longer: with an expired CRL at the broker this one can't connect until it renews it.
const CRL_DELAY_MS = 10000;

let seq = 0;

// QoS 1, not retained (OpenPiste/protocols docs/deployment.md §8).
function publishResponse(topic, body) {
  Presence.publish(topic, JSON.stringify({ protocol: 'OPP2', version: '1.0', seq: ++seq, ts: Date.now(), ...body }));
}

async function main() {
  const { key, cert } = await Identity.ensure();
  const socket = await Admin.listen(Config.SOCKET);
  console.log(`[authenticator] admin socket ${Config.SOCKET}`);

  Presence.start({
    url: Config.BROKER_URL,
    tls: { key, cert, ca: fs.readFileSync(CA.CA_CERT) },
    topics: [REQUEST_TOPIC],
    onMessage: (topic, message) => { if (topic === REQUEST_TOPIC) handleProvisionRequest(message, publishResponse); },
  });

  // Not essential: devices can be provisioned from the CMS without it.
  let web = null;
  try {
    web = await WebServer.listen(Config.WEB_PORT);
    console.log(`[authenticator] web page on port ${Config.WEB_PORT} (HTTPS)`);
  } catch (e) {
    console.error('[authenticator] no web page:', e.message);
  }

  setTimeout(() => CrlRenewal.start(), CRL_DELAY_MS);

  const stop = () => {
    socket.close();
    web?.close();
    Presence.stop().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error('[authenticator] cannot start:', e.message);
  process.exit(1);
});
