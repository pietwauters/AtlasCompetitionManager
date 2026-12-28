'use strict';
// Called by scripts/restore-atlas.sh, which stops Atlas first. Doesn't use db/index.js: that
// would open the database that is being replaced.
const Database = require('better-sqlite3');
const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT, 'data', 'atlas.db');
const INCOMING = path.join(ROOT, 'data', 'restore.tmp.db');

// Returns the broker's address in the backup.
function check(file) {
  if (fs.readFileSync(file).subarray(0, 15).toString() !== 'SQLite format 3') throw new Error('This is not a backup of Atlas');
  const db = new Database(file);
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('This backup is damaged');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (!tables.has('competitions') || !tables.has('schema_migrations')) throw new Error('This is not a backup of Atlas');
    const known = new Set(fs.readdirSync(path.join(ROOT, 'db', 'migrations')));
    if (db.prepare('SELECT filename FROM schema_migrations').all().some((r) => !known.has(r.filename))) {
      throw new Error('This backup was made by a newer version of Atlas: update Atlas on this machine first');
    }
    return db.prepare("SELECT value FROM settings WHERE key = 'opp2_broker_url'").get()?.value;
  } finally {
    db.close();
  }
}

// Leaving WAL needs to be alone, so this finds an Atlas that still runs. It also puts
// everything in the one file.
function checkNotInUse() {
  const db = new Database(DB_PATH, { timeout: 500 });
  try {
    if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new Error('in use');
  } catch (e) {
    if (e.message !== 'in use' && e.code !== 'SQLITE_BUSY') throw e;
    throw new Error('Atlas is still running. Stop it first.');
  } finally {
    db.close();
  }
}

try {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  // From standard input: the file may be in a folder that Atlas's user can't read.
  fs.writeFileSync(INCOMING, fs.readFileSync(0), { mode: 0o644 });
  const broker = check(INCOMING);
  if (fs.existsSync(DB_PATH)) {
    checkNotInUse();
    const kept = path.join(ROOT, 'data', `atlas-before-restore-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.db`);
    fs.renameSync(DB_PATH, kept);
    console.log(`What was here before is kept in ${kept}`);
  }
  fs.renameSync(INCOMING, DB_PATH);
  console.log('Restored.');
  if (broker) console.log(`Atlas now connects to the broker at ${broker}. Is that another machine? Change it on the admin page.`);
} catch (e) {
  fs.rmSync(INCOMING, { force: true });
  console.error(`${e.message}. Nothing changed.`.replace('..', '.'));
  process.exit(1);
}
