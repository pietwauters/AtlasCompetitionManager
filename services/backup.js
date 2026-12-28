'use strict';
const Database = require('better-sqlite3');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const db   = require('../db');

const stmtVacuumInto = db.prepare('VACUUM INTO ?');

// Passwords and codes of paired devices, from before the authenticator had its own database.
const CLEAR_OLD_SECRETS = 'DELETE FROM mqtt_credentials; DELETE FROM tier_a_tickets;';

const Backup = {
  // Atlas's database as a file, while Atlas runs. Without a password, so without anything
  // that gives access: no login sessions and no passwords of devices.
  create() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-')); // 0700
    try {
      const file = path.join(dir, 'copy.db');
      stmtVacuumInto.run(file);
      const copy = new Database(file);
      copy.pragma('foreign_keys = OFF');
      copy.exec(`DELETE FROM sessions; ${CLEAR_OLD_SECRETS} VACUUM;`); // VACUUM: also from the free pages
      copy.close();
      return fs.readFileSync(file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },

  fileName() {
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    return `atlas-backup-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.db`;
  },

  // Once the authenticator is a service, it has them, and Atlas may not.
  clearOldSecrets() {
    db.pragma('secure_delete = ON');
    db.transaction(() => db.exec(CLEAR_OLD_SECRETS))();
    db.pragma('secure_delete = OFF');
  },
};

module.exports = Backup;
