-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Piet Wauters
-- A code that comes in again after it was used means that someone else knew it
-- (OpenPiste/protocols docs/deployment.md §8): what is needed to alert the operator.
ALTER TABLE tier_a_tickets ADD COLUMN key_hash TEXT;          -- SHA-256 of the public key that used the code
ALTER TABLE tier_a_tickets ADD COLUMN certificate_id INTEGER; -- the certificate issued for it
ALTER TABLE tier_a_tickets ADD COLUMN reused_at TEXT;         -- last request with the code and another key
ALTER TABLE tier_a_tickets ADD COLUMN reused_by TEXT;         -- the device_id that request gave
ALTER TABLE tier_a_tickets ADD COLUMN reuse_closed_at TEXT;   -- the operator revoked or accepted the certificate
