'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Slots: broker identities prepared in advance (docs/authenticator-step6b-design.md §1,
// OpenPiste/protocols docs/deployment.md §11). Their access rules are written to the broker
// once, by an administrator; pairing a device then only takes a free slot here. That needs
// no elevated permission, and no restart on platforms where the broker can't reload.
const db = require('./db');

const DEFAULT_COUNTS = { apparatus: 60, remote: 60, scoresheet: 60, var: 20 };
const MAX_PER_ROLE = 500;
// A revoked device stays connected through a reload. Its slot rests this long, so that no
// other device gets a name that is still in use, and it doesn't get its rights back.
const REST = '-1 day';

const stmtInsert = db.prepare(`
  INSERT OR IGNORE INTO slots (name, role, number)
  SELECT @name, @role, @number WHERE NOT EXISTS (
    SELECT 1 FROM tier_a_certificates WHERE cn IS NULL AND role || '-' || device_id = @name)
`);
const stmtMaxNumber = db.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM slots WHERE role = ?');
const stmtEndRest = db.prepare(`UPDATE slots SET revoked_at = NULL WHERE revoked_at <= datetime('now', '${REST}')`);
const stmtList = db.prepare('SELECT name, role, revoked_at FROM slots ORDER BY role, number');
const stmtMarkNone = db.prepare('UPDATE slots SET installed = 0');
const stmtMarkInstalled = db.prepare('UPDATE slots SET installed = 1 WHERE name = ?');
const stmtOfDevice = db.prepare('SELECT name FROM slots WHERE role = ? AND device_id = ? AND installed = 1');
const stmtNextFree = db.prepare(`
  SELECT name FROM slots
  WHERE role = ? AND installed = 1 AND device_id IS NULL AND revoked_at IS NULL
  ORDER BY number LIMIT 1
`);
const stmtClaim = db.prepare('UPDATE slots SET device_id = @deviceId, revoked_at = NULL WHERE name = @name');
const stmtForget = db.prepare('UPDATE slots SET device_id = NULL WHERE role = ? AND device_id = ?');
const stmtRelease = db.prepare('UPDATE slots SET device_id = NULL WHERE name = ?');
const stmtRest = db.prepare(`UPDATE slots SET device_id = NULL, revoked_at = datetime('now') WHERE name = ?`);
const stmtStats = db.prepare(`
  SELECT role, COUNT(*) AS total, SUM(installed) AS installed,
         SUM(installed = 1 AND device_id IS NULL AND revoked_at IS NULL) AS free,
         SUM(revoked_at IS NOT NULL) AS resting
  FROM slots GROUP BY role
`);

const slotName = (role, number) => `${role}-${String(number).padStart(2, '0')}`;

const createUpTo = db.transaction((role, count) => {
  for (let number = 1; number <= count; number++) stmtInsert.run({ name: slotName(role, number), role, number });
});

const Slots = {
  // Before the access rules are written: every role has its default number of slots.
  prepare() {
    for (const [role, count] of Object.entries(DEFAULT_COUNTS)) createUpTo(role, count);
    stmtEndRest.run();
    return stmtList.all();
  },

  add(role, count) {
    if (!Object.hasOwn(DEFAULT_COUNTS, role)) throw new Error(`role must be one of ${Object.keys(DEFAULT_COUNTS).join(', ')}`);
    const total = Math.max(DEFAULT_COUNTS[role], stmtMaxNumber.get(role).n) + count;
    if (!Number.isInteger(count) || count < 1 || total > MAX_PER_ROLE) {
      throw new Error(`count must be a whole number, and at most ${MAX_PER_ROLE} slots per role`);
    }
    createUpTo(role, total);
    return total;
  },

  // After the broker has loaded the rules of these slots, and of no others.
  markInstalled: db.transaction((names) => {
    stmtMarkNone.run();
    for (const name of names) stmtMarkInstalled.run(name);
  }),

  // The slot this device already has, or a free one: { name, isNew }. null if there is none.
  claim(role, deviceId) {
    const own = stmtOfDevice.get(role, deviceId);
    if (own) return { name: own.name, isNew: false };
    const free = stmtNextFree.get(role);
    if (!free) return null;
    stmtForget.run(role, deviceId); // one the broker has no rule for
    stmtClaim.run({ name: free.name, deviceId });
    return { name: free.name, isNew: true };
  },

  hold(name, deviceId) { stmtClaim.run({ name, deviceId }); },
  release(name) { stmtRelease.run(name); },
  rest(name) { stmtRest.run(name); },
  stats() { return stmtStats.all(); },
};

module.exports = Slots;
