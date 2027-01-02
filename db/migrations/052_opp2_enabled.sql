-- "opp2_enabled" was 0 on every installation where nobody had pressed Connect, but Atlas connected at
-- every start all the same. From now on a 0 is obeyed, so first make it say what really happened.
UPDATE settings SET value = '1' WHERE key = 'opp2_enabled';
