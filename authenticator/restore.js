'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Puts a backup (backup.js) in place of the authenticator's own data, which is kept in a
// folder next to it. The authenticator must not run, and this file may not load db.js: it
// would open the database that is being replaced.
const crypto   = require('crypto');
const Database = require('better-sqlite3');
const fs       = require('fs');
const path     = require('path');
const BackupFile = require('./backupFile');
const { DATA_DIR, TLS_DIR } = require('./config');

const DB_PATH = path.join(DATA_DIR, 'authenticator.db');
const TLS_FILES = [
  'ca.key', 'ca.crt', 'ca.crl', 'ca.srl', 'ca-db',
  'authenticator-client.key', 'authenticator-client.crt', 'authenticator-web.key', 'authenticator-web.crt',
];
// Certificates issued after the backup are unknown to it. Their numbers must not be used
// again, and the broker must not see a CRL with a lower number.
const SKIP = 0x1000n;

// Leaving WAL needs to be alone, so this finds any other program that has it open. It also
// puts everything in the one file.
function checkNotInUse() {
  if (!fs.existsSync(DB_PATH)) return;
  const db = new Database(DB_PATH, { timeout: 500 });
  try {
    if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new Error('in use');
  } catch (e) {
    if (e.message !== 'in use' && e.code !== 'SQLITE_BUSY') throw e;
    throw new Error('The authenticator is still running (or the competition software, when it is part of it). Stop it first.');
  } finally {
    db.close();
  }
}

function prepareDatabase(file) {
  const db = new Database(file);
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('The database in this backup is damaged');
    const known = new Set(fs.readdirSync(path.join(__dirname, 'migrations')));
    // dynamic-sql-ok: a database that is only open here
    if (db.prepare('SELECT filename FROM schema_migrations').all().some((r) => !known.has(r.filename))) {
      throw new Error('This backup was made by a newer version of the authenticator: update this one first');
    }
    // dynamic-sql-ok: idem
    const update = db.prepare('UPDATE authenticator_ca_counters SET value = ? WHERE name = ?');
    // dynamic-sql-ok: idem
    const counters = db.prepare('SELECT name, value FROM authenticator_ca_counters').all();
    for (const { name, value } of counters) update.run((BigInt(`0x${value}`) + SKIP).toString(16).toUpperCase(), name);
  } finally {
    db.close();
  }
}

// Returns { createdAt, kept }: the folder with what was here before, or null.
async function restore(file, password) {
  const { createdAt, contents } = await BackupFile.open(file, password);
  const { database, caKey, caCert } = contents;
  if (!new crypto.X509Certificate(caCert).checkPrivateKey(crypto.createPrivateKey(caKey))) {
    throw new Error('The CA key in this backup does not belong to its certificate');
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(TLS_DIR, { recursive: true });
  const incoming = path.join(DATA_DIR, 'restore.tmp.db');
  const kept = path.join(DATA_DIR, `before-restore-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`);
  const moved = [];
  try {
    fs.writeFileSync(incoming, database, { mode: 0o600 });
    prepareDatabase(incoming);
    checkNotInUse();
    for (const from of [DB_PATH, ...TLS_FILES.map((f) => path.join(TLS_DIR, f))]) {
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(kept, { recursive: true, mode: 0o700 });
      const to = path.join(kept, path.basename(from));
      fs.renameSync(from, to);
      moved.push([from, to]);
    }
    fs.writeFileSync(path.join(TLS_DIR, 'ca.key'), caKey, { mode: 0o600 });
    fs.writeFileSync(path.join(TLS_DIR, 'ca.crt'), caCert, { mode: 0o644 });
    fs.renameSync(incoming, DB_PATH);
  } catch (e) {
    for (const [from, to] of moved) fs.renameSync(to, from);
    fs.rmSync(incoming, { force: true });
    throw e;
  }
  return { createdAt, kept: moved.length ? kept : null };
}

module.exports = { restore };
