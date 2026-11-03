-- Pool flights: which flight (group of pools starting together) each pool
-- belongs to. Decided and published before the competition, while referees
-- are assigned on the day, so it has to be stored rather than derived from
-- the pipeline schedule. NULL = flights not planned for this pool.
ALTER TABLE pools ADD COLUMN flight INTEGER;

-- Planned gap between flights, and whether the flights are frozen because the
-- schedule has been published (proposals may then no longer be applied).
ALTER TABLE phases ADD COLUMN flight_buffer_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE phases ADD COLUMN flights_locked INTEGER NOT NULL DEFAULT 0;
