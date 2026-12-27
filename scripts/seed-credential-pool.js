'use strict';
// Run from the project root: node scripts/seed-credential-pool.js
//
// Idempotent first-time seeding of the scoresheet MQTT credential pool — skips if
// any credentials already exist. Shared by install.sh and update.sh so both stay
// in sync. For adding more credentials to an already-seeded pool, use
// scripts/top-up-credential-pool.js instead (that one is not idempotent by design).
require('../db/migrator').migrate();
const { api: Authenticator } = require('../lib/authenticatorLink');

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
