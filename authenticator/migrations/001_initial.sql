-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Piet Wauters
-- The authenticator's own database (docs/authenticator-split-plan.md, step 2b).
-- Same tables as Atlas had in atlas.db (migrations 028, 029, 030, 049), with one
-- change: a ticket's creator is a plain text label, since the operators' user table
-- belongs to the CMS, not to the authenticator.

-- Tier B: the pool of MQTT username/password credentials for e-scoresheets.
CREATE TABLE mqtt_credentials (
  id           INTEGER PRIMARY KEY,
  username     TEXT    NOT NULL UNIQUE,
  password     TEXT    NOT NULL,
  device_label TEXT,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  assigned_at  TEXT,
  revoked_at   TEXT
);

-- Tier A: operator-issued, short-lived, single-use ticket codes, one role each
-- (never 'software').
CREATE TABLE tier_a_tickets (
  id           INTEGER PRIMARY KEY,
  code         TEXT    NOT NULL,
  role         TEXT    NOT NULL CHECK(role IN ('apparatus', 'scoresheet', 'remote', 'var')),
  device_label TEXT,
  created_by   TEXT,   -- who issued it, as a label (e.g. the CMS user name)
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT    NOT NULL,
  redeemed_at  TEXT
);

-- Tier A: one row per issued certificate. 'software' only for the CMS's own
-- certificate, which is issued without a ticket.
CREATE TABLE tier_a_certificates (
  id           INTEGER PRIMARY KEY,
  serial       TEXT    NOT NULL UNIQUE,
  device_id    TEXT    NOT NULL,
  role         TEXT    NOT NULL CHECK(role IN ('apparatus', 'scoresheet', 'remote', 'var', 'software')),
  device_label TEXT,
  cert_pem     TEXT    NOT NULL,
  issued_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  revoked_at   TEXT
);

-- The CA's counters: next_serial (hex, the next certificate's serial number) and
-- crl_number (hex, the last CRL number used).
CREATE TABLE authenticator_ca_counters (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Every revoked certificate still to be listed on the CRL, until its own expiry.
-- Separate from tier_a_certificates, whose revoked rows the operator may purge:
-- purging must never un-revoke.
CREATE TABLE authenticator_revocations (
  serial     TEXT PRIMARY KEY,
  revoked_at TEXT NOT NULL, -- ISO 8601
  expires_at TEXT NOT NULL  -- ISO 8601, the certificate's notAfter
);

-- Facts about this database itself, e.g. that the import from atlas.db is done.
CREATE TABLE authenticator_meta (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
