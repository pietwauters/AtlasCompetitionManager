'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's own database (docs/authenticator-split-plan.md, step 2b):
// data/authenticator/authenticator.db, with its own migrations in
// authenticator/migrations/. In a folder of its own, so that step 3 (a separate
// service user) only has to change the owner of one folder.
//
// The one remaining link to Atlas: on first use, the authenticator's data is
// imported once from Atlas's database (data/atlas.db), where it lived before.
const Database = require('better-sqlite3');
const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_DIR   = path.join(DATA_DIR, 'authenticator');
const DB_PATH  = path.join(DB_DIR, 'authenticator.db');
const ATLAS_DB_PATH = path.join(DATA_DIR, 'atlas.db');
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

fs.mkdirSync(DB_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma('busy_timeout = 5000'); // Atlas and a script may open it at the same time
// Switching a new file to WAL needs exclusive access for a moment, and SQLite does not
// always wait for it: when several processes create the database at once, retry.
for (let attempt = 0; db.pragma('journal_mode', { simple: true }) !== 'wal'; attempt++) {
  try {
    db.pragma('journal_mode = WAL');
  } catch (e) {
    if (e.code !== 'SQLITE_BUSY' || attempt >= 50) throw e;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // 20 ms
  }
}
db.pragma('foreign_keys = ON');

db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  filename   TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
const stmtListMigrations = db.prepare('SELECT filename FROM schema_migrations');
const stmtFindMigration = db.prepare('SELECT 1 FROM schema_migrations WHERE filename = ?');
const stmtRecordMigration = db.prepare('INSERT INTO schema_migrations (filename) VALUES (?)');

function migrate() {
  const applied = new Set(stmtListMigrations.all().map((r) => r.filename));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const done = db.transaction(() => {
      // Checked again inside the write lock: another process may have just applied it.
      if (stmtFindMigration.get(file)) return false;
      db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      stmtRecordMigration.run(file);
      return true;
    }).immediate();
    if (done) console.log(`[authenticator] applied migration ${file}`);
  }
}

migrate();

// Tables copied from atlas.db, with the columns to read there. created_by was a
// user id; it becomes that user's name.
const IMPORTS = [
  ['mqtt_credentials', 'id, username, password, device_label, created_at, assigned_at, revoked_at'],
  ['tier_a_tickets', `id, code, role, device_label,
     (SELECT username FROM atlas.users u WHERE u.id = t.created_by), created_at, expires_at, redeemed_at`],
  ['tier_a_certificates', 'id, serial, device_id, role, device_label, cert_pem, issued_at, revoked_at'],
  // From Atlas migration 049 (step 2a). Copying these matters: without the counters,
  // ca.js would import OpenSSL's old ca-db/ again and reuse serial numbers.
  ['authenticator_ca_counters', 'name, value'],
  ['authenticator_revocations', 'serial, revoked_at, expires_at'],
];

const stmtImportDone = db.prepare("SELECT 1 FROM authenticator_meta WHERE name = 'atlas_import'");
const stmtRecordImport = db.prepare("INSERT INTO authenticator_meta (name, value) VALUES ('atlas_import', ?)");
const stmtAttachAtlas = db.prepare('ATTACH DATABASE ? AS atlas');

// Once per installation: copies the authenticator's rows from atlas.db, then records
// that it did, so it never runs again. atlas.db is only read; its tables stay there
// as a backup. Nothing to import (a new installation) is recorded the same way.
function importFromAtlasOnce() {
  if (stmtImportDone.get()) return;
  const haveAtlas = fs.existsSync(ATLAS_DB_PATH);
  if (haveAtlas) stmtAttachAtlas.run(ATLAS_DB_PATH);
  try {
    db.transaction(() => {
      // Checked again inside the write lock: another process may have just done it.
      if (stmtImportDone.get()) return;
      const counts = {};
      if (haveAtlas) {
        // dynamic-sql-ok: reads the attached atlas.db, which exists only during the import
        const atlasTables = new Set(db.prepare("SELECT name FROM atlas.sqlite_master WHERE type = 'table'").all().map((r) => r.name));
        for (const [table, columns] of IMPORTS) {
          if (!atlasTables.has(table)) continue;
          if (table === 'tier_a_tickets' && !atlasTables.has('users')) continue;
          // dynamic-sql-ok: table name from the fixed IMPORTS list above
          const target = db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name).join(', ');
          // dynamic-sql-ok: table and columns from the fixed IMPORTS list above
          counts[table] = db.prepare(`INSERT INTO main.${table} (${target}) SELECT ${columns} FROM atlas.${table} t`).run().changes;
        }
      }
      const summary = Object.entries(counts).map(([t, n]) => `${t} ${n}`).join(', ') || 'nothing to import';
      stmtRecordImport.run(`${new Date().toISOString()}: ${summary}`);
      console.log(`[authenticator] own database ${DB_PATH}: imported from atlas.db: ${summary}`);
    }).immediate();
  } finally {
    if (haveAtlas) db.exec('DETACH DATABASE atlas');
  }
}

importFromAtlasOnce();

module.exports = db;
