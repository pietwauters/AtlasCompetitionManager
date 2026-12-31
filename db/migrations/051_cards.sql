-- One list of cards per bout. Until now only a card with a reason was kept
-- (card_reasons), so a card without one was missing from the results file.
-- A card may come from the scoring device, the e-scoresheet or an operator, so
-- the reason and the piste are optional. A withdrawn card stays, marked.
CREATE TABLE cards (
  id                  INTEGER PRIMARY KEY,
  bout_id             INTEGER REFERENCES bouts(id) ON DELETE SET NULL,
  piste_id            TEXT,
  side                TEXT    NOT NULL CHECK(side IN ('left','right')),
  card                TEXT    NOT NULL CHECK(card IN ('yellow','red','black')),
  reason              TEXT,
  source              TEXT    NOT NULL CHECK(source IN ('apparatus','scoresheet','manual')),
  on_device           INTEGER NOT NULL DEFAULT 0, -- the scoring device is showing this card
  official_referee_id INTEGER REFERENCES referees(id) ON DELETE SET NULL,
  official_role       TEXT,
  recorded_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  withdrawn_at        TEXT
);
INSERT INTO cards (id, bout_id, piste_id, side, card, reason, source, official_referee_id, official_role, recorded_at)
  SELECT id, bout_id, piste_id, side, card, reason, 'scoresheet', official_referee_id, official_role, recorded_at
  FROM card_reasons;
DROP TABLE card_reasons;
CREATE INDEX idx_cards_bout ON cards(bout_id);
