'use strict';
// Run from the project root: node scripts/top-up-credential-pool.js [count=10]
//
// Atlas-DB side only (docs/security-provisioning-discussion.md §4.5) — generates new
// unique-per-device MQTT credentials and stores them in mqtt_credentials, unassigned.
// Does NOT touch Mosquitto. Run scripts/sync-mosquitto-scoresheet-acl.sh afterward to
// push the new credentials out to the broker.
require('../db/migrator').migrate();
const { api: Authenticator } = require('../lib/authenticatorLink');

async function main() {
  const count = Number(process.argv[2]) || 10;
  const created = await Authenticator.createPoolBatch(count);
  const stats = await Authenticator.poolStats();

  console.log(`Added ${created.length} credential(s) to the pool:`);
  created.forEach((username) => console.log(`  ${username}`));
  console.log('');
  console.log(`Pool now: ${stats.total} total, ${stats.free} free, ${stats.assigned} assigned, ${stats.revoked} revoked.`);
  console.log('');
  console.log('Next: run scripts/sync-mosquitto-scoresheet-acl.sh on the broker host to');
  console.log('push these new credentials to Mosquitto.');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
