'use strict';
// Run from the project root: node scripts/backup-atlas.js [file]
//
// A backup of Atlas's database while it runs, the same as the button on the admin page.
// Restore it with scripts/restore-atlas.sh. Contains personal data, but no keys: the
// authenticator has its own backup (sudo openpiste-authenticator backup).
const fs = require('fs');
const Backup = require('../services/backup');

const file = process.argv[2] || Backup.fileName();
try {
  fs.writeFileSync(file, Backup.create(), { mode: 0o600, flag: 'wx' }); // never over an existing file
  console.log(`Backup: ${file}`);
} catch (e) {
  console.error(e.code === 'EEXIST' ? `${file} already exists` : e.message);
  process.exit(1);
}
