-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Piet Wauters
-- Broker identities prepared in advance (OpenPiste/protocols docs/deployment.md §11), so
-- that pairing a device does not change the broker's access rules.

-- free: no device_id and no revoked_at. In use: device_id. Resting after a revocation:
-- revoked_at, because the revoked device may still be connected under this name.
CREATE TABLE slots (
  name       TEXT    PRIMARY KEY,           -- the certificate's CN, e.g. apparatus-07
  role       TEXT    NOT NULL CHECK(role IN ('apparatus', 'scoresheet', 'remote', 'var')),
  number     INTEGER NOT NULL,
  device_id  TEXT,
  revoked_at TEXT,
  installed  INTEGER NOT NULL DEFAULT 0,    -- 1: the broker has this slot's access rule
  UNIQUE (role, number)
);
CREATE UNIQUE INDEX slots_device ON slots (role, device_id) WHERE device_id IS NOT NULL;

-- The name in the certificate. NULL for one issued before there were slots, or imported
-- from atlas.db: its name is role-device_id.
ALTER TABLE tier_a_certificates ADD COLUMN cn TEXT;
