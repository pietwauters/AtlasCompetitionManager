-- The FIE reuses its competition numbers every season (740 was Championnats d'Europe in
-- both 2025/2026 and 2026/2027), so a number alone doesn't identify a competition:
-- importing the new season's file would have overwritten last season's competition.
ALTER TABLE competitions ADD COLUMN fie_season TEXT;

UPDATE competitions
SET fie_season = (SELECT t.fie_season FROM tournaments t WHERE t.id = competitions.tournament_id)
WHERE fie_id IS NOT NULL;

DROP INDEX ux_competitions_fie_id;
CREATE UNIQUE INDEX ux_competitions_fie_id
  ON competitions(fie_id, COALESCE(fie_season, '')) WHERE fie_id IS NOT NULL;
