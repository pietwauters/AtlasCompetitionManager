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
const mqtt  = require('mqtt');
const CA    = require('./ca');
const Admin = require('./admin');
const Identity = require('./identity');
const CrlRenewal = require('./crlRenewal');
const { REQUEST_TOPIC, handleProvisionRequest } = require('./mqttProvisioning');

let client = null;
let seq = 0;

// QoS 1, not retained (OpenPiste/protocols docs/deployment.md §8).
function publishResponse(topic, body) {
  client.publish(topic, JSON.stringify({ protocol: 'OPP2', version: '1.0', seq: ++seq, ts: Date.now(), ...body }), { qos: 1 });
}

async function main() {
  const { key, cert } = await Identity.ensure();
  const socket = await Admin.listen(Config.SOCKET);
  console.log(`[authenticator] admin socket ${Config.SOCKET}`);

  client = mqtt.connect(Config.BROKER_URL, {
    clientId: `openpiste-authenticator-${process.pid}`,
    key, cert, ca: fs.readFileSync(CA.CA_CERT), rejectUnauthorized: true, reconnectPeriod: 5000,
  });
  client.on('connect', () => {
    console.log(`[authenticator] connected to ${Config.BROKER_URL} as ${Identity.CN}`);
    client.subscribe(REQUEST_TOPIC, { qos: 1 }, (err) => {
      if (err) console.error('[authenticator] cannot subscribe to provisioning requests:', err.message);
    });
  });
  client.on('message', (topic, message) => {
    if (topic === REQUEST_TOPIC) handleProvisionRequest(message, publishResponse);
  });
  client.on('error', (e) => console.error('[authenticator] MQTT error:', e.message));
  client.on('offline', () => console.warn('[authenticator] broker not reachable, retrying'));

  CrlRenewal.start();

  const stop = () => {
    socket.close();
    client.end(false, {}, () => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error('[authenticator] cannot start:', e.message);
  process.exit(1);
});
