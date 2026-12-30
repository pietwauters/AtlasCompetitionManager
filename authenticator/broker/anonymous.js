'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Clients without a name at the broker, for the change to only paired devices.
const fs   = require('fs');
const mqtt = require('mqtt');
const CA     = require('../ca');
const Config = require('../config');

const ROLES = ['apparatus', 'remote', 'var'];
const OFFLINE = '{"online":false}';
const READ_MS = 1500; // for the retained messages to arrive after subscribing

// Who is connected without a name according to Mosquitto's log: [{ id, address }].
// The log is Mosquitto's own text, but the client chose its id: only printable characters.
function connectedWithoutName(log) {
  const clients = new Map();
  for (const line of log.split('\n')) {
    const text = line.replace(/^\S+: /, '');
    if (/^mosquitto version \S+ (starting|terminating)/.test(text)) { clients.clear(); continue; }
    const start = text.match(/^New client connected from (\S+?)(?::\d+)? as (.*) \(p\d+, c\d+, k\d+(, u'.*')?\)\.$/);
    if (start) {
      const [, address, id, name] = start;
      if (name) clients.delete(id); else clients.set(id, address);
      continue;
    }
    const end = text.match(/^(?:Client|Socket error on client|Bad socket read\/write on client) (.*)$/);
    if (!end) continue;
    for (const id of clients.keys()) {
      if (end[1].startsWith(id) && /^(,|\.|:| \[| closed| disconnected| has exceeded| already connected| been)/.test(end[1].slice(id.length))) clients.delete(id);
    }
  }
  return [...clients].map(([id, address]) => ({ id: id.replace(/[^\x20-\x7e]/g, '?').slice(0, 60), address }));
}

// Sets every scoring device, remote and video system that seems online to offline: a device
// that the broker is about to ignore can't do that itself any more. Paired devices announce
// themselves again when the broker restarts. Only works while the broker is open.
// Resolves to how many.
async function setOffline() {
  const url = Config.PLAIN_BROKER_URL;
  const client = await mqtt.connectAsync(url, {
    ...(url.startsWith('mqtts:') ? { ca: fs.readFileSync(CA.CA_CERT) } : {}), reconnectPeriod: 0, connectTimeout: 5000,
  }, false);
  try {
    const online = new Set();
    client.on('message', (topic, message) => {
      try { if (JSON.parse(message).online === true) online.add(topic); } catch { /* not a connection message */ }
    });
    await client.subscribeAsync(ROLES.map((r) => `openpiste/+/${r}/connection`), { qos: 1 });
    await new Promise((resolve) => { setTimeout(resolve, READ_MS); });
    await Promise.all([...online].map((topic) => client.publishAsync(topic, OFFLINE, { qos: 1, retain: true })));
    return online.size;
  } finally {
    await client.endAsync();
  }
}

module.exports = { connectedWithoutName, setOffline };
