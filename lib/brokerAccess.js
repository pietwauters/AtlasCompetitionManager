'use strict';
// Whether the broker is open: may anybody write scores without being paired? Read from the
// authenticator's retained `connection` message (OpenPiste/protocols docs/deployment.md §11,
// §15), so it also works with an authenticator of another make:
//   with provisioning_tiers     only paired devices
//   without                     open
//   no message at all           no authenticator, so open
//   offline                     says nothing: the broker keeps its rules
// An authenticator inside Atlas sends no such message, so that one is asked directly.
const { api, mode } = require('./authenticatorLink');

const TOPIC = 'openpiste/_system/authenticator/connection';
const WAIT_MS = 5000; // for the retained message after subscribing

let access = null; // 'paired-only' | 'open' | null: not known (yet)
let timer = null;

module.exports = {
  TOPIC,
  connected() {
    access = null;
    clearTimeout(timer);
    timer = setTimeout(() => { access ??= 'open'; }, WAIT_MS);
    timer.unref();
  },
  message(raw) {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    clearTimeout(timer);
    if (m?.online === true) access = Array.isArray(m.provisioning_tiers) ? 'paired-only' : 'open';
  },
  async get() {
    return mode === 'embedded' ? (await api.presence()).access : access;
  },
};
