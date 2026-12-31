'use strict';
// Keeps the list of cards (services/cards.js) in step with what the scoring device shows.
// A device only says which cards it shows now, not why that changed. Fewer cards can mean that
// the referee withdrew one, but also that a new bout started or that the device restarted.
const Card = require('../services/cards');

const count = (score, side, card) => {
  const s = score?.[side] || {};
  if (card === 'red') return Math.max(0, Math.min(9, Number(s.red_cards) || 0));
  return s[`${card}_card`] ? 1 : 0;
};
const KINDS = ['left', 'right'].flatMap((side) => ['yellow', 'red', 'black'].map((card) => ({ side, card, key: `${side}.${card}` })));

// `old`: cards still on the display that belong to an earlier bout, until the device clears them.
const start = () => ({ boutId: null, shown: {}, old: {}, returned: true, adopt: true });

const PisteCards = {
  start,

  // Atlas gave the device a bout, which it starts without cards.
  newBout(tracker, boutId) {
    tracker.boutId = boutId;
    tracker.old    = { ...tracker.shown };
    tracker.returned = tracker.adopt = false;
    if (boutId) Card.releaseBout(boutId);
  },

  // The device was away: it kept its cards, lost them, or gets them back in steps.
  deviceReturned(tracker) { tracker.returned = tracker.adopt = true; },

  // Returns true if the list of this bout changed.
  score(tracker, boutId, pisteId, score) {
    const { returned, adopt } = tracker;
    tracker.returned = false;
    tracker.boutId = boutId;
    let changed = false;
    for (const { side, card, key } of KINDS) {
      const shown = count(score, side, card);
      tracker.shown[key] = shown;
      tracker.old[key]   = Math.min(tracker.old[key] || 0, shown);
      if (!boutId) continue;
      if (Card.syncDevice({ boutId, pisteId, side, card, count: shown - tracker.old[key], returned, adopt })) changed = true;
    }
    return changed;
  },
};

module.exports = PisteCards;
