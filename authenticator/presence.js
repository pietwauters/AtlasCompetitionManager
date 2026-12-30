'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The service's MQTT connection and its `connection` message (OpenPiste/protocols
// docs/deployment.md §11), with which it also finds a second authenticator on the broker.
//
// It first connects without a Last Will and reads the retained message: a Last Will of an
// authenticator that only waits would report the active one offline. Once it is active it
// connects again, with the Last Will.
const crypto = require('crypto');
const mqtt   = require('mqtt');
const db     = require('./db');
const CA     = require('./ca');
const Identity = require('./identity');
const Standby = require('./standby');
const Access = require('./access');
const { version } = require('./package.json');

const TOPIC   = 'openpiste/_system/authenticator/connection';
const OFFLINE = '{"online":false}';
const SOFTWARE = 'OpenPiste authenticator';

const TIMES = {
  read: 1500,      // for the retained message to arrive after subscribing
  answer: 3000,    // for a running authenticator to correct a wrong "offline"
  takeOver: 60000, // the other one must stay away this long: an update restarts it
};

const stmtGetMeta = db.prepare('SELECT value FROM authenticator_meta WHERE name = ?');
const stmtSetMeta = db.prepare(`
  INSERT INTO authenticator_meta (name, value) VALUES (?, ?)
  ON CONFLICT (name) DO UPDATE SET value = excluded.value
`);
const lastSent = () => stmtGetMeta.get('connection_message')?.value;

let opts;               // { url, tls, topics, onMessage }
let client = null;
let stopping = false;
let announced = false;  // on this connection
let ignored = null;     // the other one's message that the operator chose to overrule
let retained = null;    // the latest message, while not active
const sent = new Set(); // own messages, to recognise their echoes
let timer = null;

// { online, raw, … }, or null for anything that is not a connection message.
function parse(message) {
  const raw = message.toString();
  try {
    const m = JSON.parse(raw);
    return m && typeof m.online === 'boolean' ? { ...m, raw } : null;
  } catch { return null; }
}

function describe(m) {
  const text = (v) => (typeof v === 'string' ? v.slice(0, 60) : null);
  return { software: text(m.software), swVersion: text(m.sw_version), sameCa: m.ca_fingerprint === CA.fingerprint() };
}

function connect(will) {
  client = mqtt.connect(opts.url, {
    // Not the process id: two machines may have the same, and would disconnect each other.
    clientId: `openpiste-authenticator-${crypto.randomBytes(6).toString('hex')}`,
    ...opts.tls, rejectUnauthorized: true, reconnectPeriod: 5000, ...(will ? { will } : {}),
  });
  const c = client;
  c.on('error', (e) => console.error('[authenticator] MQTT error:', e.message));
  c.on('offline', () => { if (!stopping) console.warn('[authenticator] broker not reachable, retrying'); });
  return c;
}

function after(ms, fn) {
  clearTimeout(timer);
  timer = setTimeout(fn, ms);
}

// ── Not active yet ──────────────────────────────────────────────────────────────────

function look() {
  const c = connect(null);
  c.on('connect', () => {
    retained = null;
    c.subscribe(TOPIC, { qos: 1 }, (err) => {
      if (err) return console.error('[authenticator] cannot read the connection message:', err.message);
      after(TIMES.read, decide);
    });
  });
  c.on('close', () => clearTimeout(timer));
  c.on('message', (topic, message) => {
    const m = parse(message);
    if (!m || c !== client) return;
    retained = m;
    if (Standby.get().mode === 'standby') follow(m);
  });
}

function decide() {
  if (Standby.get().mode === 'standby') return follow(retained);
  if (!retained?.online) return activate();
  if (retained.raw !== lastSent()) return wait(retained);
  // Its own last message: left behind by a power cut, or this is a copy and the original
  // is still running. A running one corrects a wrong "offline" at once.
  const mine = retained;
  retained = null;
  client.publish(TOPIC, OFFLINE, { qos: 1, retain: true });
  after(TIMES.answer, () => {
    if (retained?.online) return wait(retained);
    console.log(`[authenticator] its own connection message was still there (seq ${mine.seq}); nobody else answered`);
    activate();
  });
}

function wait(m) {
  Standby.set('standby', describe(m));
  console.warn('[authenticator] another authenticator is active on this broker: this one only waits');
}

// While waiting: m is the latest message, or null when the broker has none.
function follow(m) {
  if (m?.online) {
    clearTimeout(timer);
    Standby.set('standby', describe(m));
  } else {
    after(TIMES.takeOver, () => {
      console.log('[authenticator] the other authenticator has gone: this one takes over');
      activate();
    });
  }
}

// ── Active ──────────────────────────────────────────────────────────────────────────

function announce() {
  const seq = (parse(lastSent() || '')?.seq || 0) + 1;
  const message = JSON.stringify({
    protocol: 'OPP2', version: '1.0', seq, online: true,
    software: SOFTWARE, sw_version: version,
    ca_fingerprint: CA.fingerprint(),
    // Says that nobody writes without a certificate or password (deployment.md §5, §15).
    ...(Access.installed() === 'paired-only' ? { provisioning_tiers: ['A', 'B'] } : {}),
  });
  stmtSetMeta.run('connection_message', message); // first, so a crash can't make it look like another's
  sent.add(message);
  client.publish(TOPIC, message, { qos: 1, retain: true }, () => { announced = true; });
}

function activate() {
  clearTimeout(timer);
  Standby.set('active', null);
  client.end();
  const c = connect({ topic: TOPIC, payload: OFFLINE, qos: 1, retain: true });
  c.on('connect', () => {
    announced = false;
    console.log(`[authenticator] connected to ${opts.url} as ${Identity.CN}`); // the installer looks for this line
    c.subscribe([TOPIC, ...opts.topics], { qos: 1 }, (err) => {
      if (err) console.error('[authenticator] cannot subscribe to provisioning requests:', err.message);
      announce();
    });
  });
  c.on('message', (topic, message) => {
    if (topic !== TOPIC) return opts.onMessage(topic, message);
    const m = parse(message);
    if (!m || c !== client || sent.has(m.raw) || m.raw === ignored) return;
    if (m.online) {
      if (Standby.get().other === null) console.warn('[authenticator] a second authenticator is online on this broker');
      return Standby.set('active', describe(m));
    }
    Standby.set('active', null);
    if (announced && !stopping) { // the other one's Last Will, or one that asks who is there
      announced = false;
      announce();
    }
  });
}

module.exports = {
  // topics and onMessage: what the service listens to while it is active.
  start(options) {
    opts = options;
    Standby.set('starting', null);
    look();
  },

  // Operator: the other one is gone for good and left its message behind.
  takeOver() {
    if (Standby.get().mode !== 'standby') return;
    ignored = retained?.raw || null;
    console.warn('[authenticator] the operator chose this authenticator');
    activate();
  },

  publish(topic, body) { client.publish(topic, body, { qos: 1 }); },

  // Resolves when the broker has the "offline" message, if this one was active.
  stop() {
    stopping = true;
    clearTimeout(timer);
    return new Promise((resolve) => {
      const end = () => client.end(false, {}, resolve);
      if (Standby.get().mode === 'active' && client.connected) {
        client.publish(TOPIC, OFFLINE, { qos: 1, retain: true }, end);
      } else end();
    });
  },

  TIMES,
};
