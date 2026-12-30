'use strict';
// Run from the project root: node scripts/seed-credential-pool.js
//
// Idempotent first-time seeding of the scoresheet MQTT credential pool — skips if
// any credentials already exist. Shared by install.sh and update.sh so both stay
// in sync. To add more: node scripts/authenticator-cli.js add-credentials 10, or as a service
// sudo openpiste-authenticator add-credentials 10.
require('../db/migrator').migrate();
const { embedded } = require('../lib/authenticatorLink');

if (!embedded) {
  console.log('The authenticator runs as a service and has its own pool, skipping.');
  process.exit(0);
}
const Authenticator = embedded.api;

async function main() {
  const stats = await Authenticator.poolStats();
  if (stats.total > 0) {
    console.log('Credential pool already provisioned, skipping.');
    process.exit(0);
  }

  const created = await Authenticator.createPoolBatch(10);
  console.log(`Created ${created.length} scoresheet MQTT credential(s) in the authenticator's database.`);
  console.log('Run scripts/sync-mosquitto-scoresheet-acl.sh to push them to Mosquitto.');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
