'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Who may write at the broker without a certificate or password: nobody ('paired-only', the
// normal choice), or scoring devices, remotes and video systems ('open', only for testing).
const db = require('./db');

const MODES = ['paired-only', 'open'];

const stmtGet = db.prepare('SELECT value FROM authenticator_meta WHERE name = ?');
const stmtSet = db.prepare(`
  INSERT INTO authenticator_meta (name, value) VALUES (?, ?)
  ON CONFLICT (name) DO UPDATE SET value = excluded.value
`);

// Nobody chose yet: an installation from before this choice existed, and that was open.
const read = (name) => (stmtGet.get(name)?.value === 'paired-only' ? 'paired-only' : 'open');

module.exports = {
  // What somebody chose; the broker gets it with its next rules.
  chosen() { return read('access'); },
  isChosen() { return !!stmtGet.get('access'); },
  choose(mode) {
    if (!MODES.includes(mode)) throw new Error(`Choose ${MODES.join(' or ')}`);
    stmtSet.run('access', mode);
  },
  // The rules that the broker has now.
  installed() { return read('access_installed'); },
  markInstalled(mode) {
    if (!MODES.includes(mode)) throw new Error(`Unknown access mode: ${mode}`);
    stmtSet.run('access_installed', mode);
  },
};
