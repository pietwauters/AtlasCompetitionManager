-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Piet Wauters
-- When a ticket code was cancelled because of too many wrong codes
-- (OpenPiste/protocols docs/deployment.md §8), so the operator can be told why.
ALTER TABLE tier_a_tickets ADD COLUMN disarmed_at TEXT;
