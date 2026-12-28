'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Makes the authenticator's backup, while it runs, and knows what changed since the last
// one: after restoring an old backup, a device that was revoked later is accepted again.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const CA   = require('./ca');
const db   = require('./db');
const BackupFile = require('./backupFile');

const stmtVacuumInto = db.prepare('VACUUM INTO ?');
const stmtCertificates = db.prepare(`
  SELECT role || '/' || device_id AS device, serial AS version
  FROM tier_a_certificates WHERE revoked_at IS NULL AND role <> 'software'
`);
const stmtCredentials = db.prepare(`
  SELECT 'user/' || username AS device, '' AS version
  FROM mqtt_credentials WHERE assigned_at IS NOT NULL AND revoked_at IS NULL
`);
const stmtGetLast = db.prepare("SELECT value FROM authenticator_meta WHERE name = 'last_backup'");
const stmtSetLast = db.prepare(`
  INSERT INTO authenticator_meta (name, value) VALUES ('last_backup', ?)
  ON CONFLICT (name) DO UPDATE SET value = excluded.value
`);
const stmtClearLast = db.prepare("DELETE FROM authenticator_meta WHERE name = 'last_backup'");

// Compared instead of times: the clock of a machine without RTC can jump.
const devices = () => Object.fromEntries([...stmtCertificates.all(), ...stmtCredentials.all()].map((d) => [d.device, d.version]));

function snapshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authenticator-')); // 0700
  try {
    const file = path.join(dir, 'copy.db');
    stmtVacuumInto.run(file);
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  // write(buffer) stores the file; when it fails, this doesn't count as a backup.
  async create(password, write) {
    const before = stmtGetLast.get()?.value;
    // Recorded first, so that the copy itself also knows that it is up to date.
    stmtSetLast.run(JSON.stringify({ at: new Date().toISOString(), devices: devices() }));
    try {
      write(await BackupFile.seal({
        database: snapshot(), caKey: fs.readFileSync(CA.CA_KEY), caCert: fs.readFileSync(CA.CA_CERT),
      }, password));
    } catch (e) {
      if (before) stmtSetLast.run(before); else stmtClearLast.run();
      throw e;
    }
  },

  // at: time of the last backup, or null. changed: devices paired or revoked since.
  status() {
    const last = JSON.parse(stmtGetLast.get()?.value ?? 'null');
    const then = last?.devices ?? {};
    const now = devices();
    const changed = [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((d) => then[d] !== now[d]);
    return { at: last?.at ?? null, changed: changed.length };
  },
};
