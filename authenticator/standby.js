'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Whether this authenticator must leave the work to another one on the same broker.
// Kept apart from presence.js, which decides it, so that api.js and crlRenewal.js don't
// need an MQTT client. Embedded in a CMS nothing sets it: always active.
const state = { mode: 'active', other: null };

module.exports = {
  // mode: 'starting' | 'active' | 'standby'
  // other: null, or { software, swVersion, sameCa } of another one that is online
  get() { return { ...state }; },
  set(mode, other) { Object.assign(state, { mode, other }); },
  // Why this one may not hand out certificates or change the broker now, or null.
  reason() {
    return state.mode === 'standby' ? 'another authenticator is active on this broker; see the pairing page' : null;
  },
};
