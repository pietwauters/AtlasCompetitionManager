'use strict';
const express        = require('express');
const Bout           = require('../services/bouts');
const Event          = require('../services/events');
const Card           = require('../services/cards');
const { emitBoutUpdated, emitCardsUpdated } = require('../lib/notifications');
const OPP2                = require('../lib/opp2Client');

const router = express.Router();

const cardAction = (fn) => (req, res) => {
  try {
    const piste = OPP2.fencedOn(req.params.id);
    if (piste) {
      throw Object.assign(new Error(`This bout is being fenced on piste ${piste}. The referee changes cards on the scoring device.`), { status: 409 });
    }
    const result = fn(req, req.session.user.username);
    emitCardsUpdated(Bout.findById(req.params.id));
    res.json(result ?? { ok: true });
  } catch (e) {
    if (!e.status) console.error('[bouts] card error:', e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not save the card.' });
  }
};

// Cards, entered or corrected by hand, but not while the bout is on a scoring device.
// They never change the score.
router.get('/cards', (req, res) => {
  const { phase_id } = req.query;
  if (!phase_id) return res.status(400).json({ error: 'phase_id query param required' });
  res.json(Card.findByPhase(phase_id));
});
router.get('/:id/cards', (req, res) => {
  try { res.json({ ...Card.forEditing(req.params.id), fenced_on: OPP2.fencedOn(req.params.id) }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
router.post('/:id/cards',           cardAction((req, by) => Card.add(req.params.id, req.body || {}, by)));
router.patch('/:id/cards/:cardId',  cardAction((req, by) => Card.change(req.params.id, req.params.cardId, req.body || {}, by)));
router.delete('/:id/cards/:cardId', cardAction((req, by) => Card.withdraw(req.params.id, req.params.cardId, by)));

// List bouts for a phase (used by de.html).
router.get('/', (req, res) => {
  const { phase_id } = req.query;
  if (!phase_id) return res.status(400).json({ error: 'phase_id query param required' });
  res.json(Bout.findByPhase(phase_id));
});

router.get('/:id', (req, res) => {
  const b = Bout.findById(req.params.id);
  if (!b) return res.status(404).json({ error: 'Bout not found' });
  res.json(b);
});

router.get('/:id/events', (req, res) => {
  const b = Bout.findById(req.params.id);
  if (!b) return res.status(404).json({ error: 'Bout not found' });
  res.json(Event.findByBout(req.params.id));
});

// Update scores.
// Body: { left_score, right_score, winner_id? }
router.patch('/:id', (req, res) => {
  const { left_score, right_score, winner_id } = req.body;
  try {
    const before = Bout.findById(req.params.id);
    if (!before) return res.status(404).json({ error: 'Bout not found' });
    const { bout: b, next, placement, cascaded } = Bout.updateScore(req.params.id, left_score, right_score, winner_id);
    Event.record({
      competition_id: b.competition_id,
      phase_id:       b.phase_id,
      bout_id:        b.id,
      event_type:     'bout.score_override',
      actor:          'manual',
      payload: {
        before: { left_score: before.left_score, right_score: before.right_score, winner_id: before.winner_id },
        after:  { left_score: b.left_score,      right_score: b.right_score,      winner_id: b.winner_id },
      },
    });
    emitBoutUpdated(b, next);
    if (placement) emitBoutUpdated(placement, null);
    for (const cb of cascaded) emitBoutUpdated(cb, null);
    res.json(b);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Undo the last score entry for this bout.
router.post('/:id/undo', (req, res) => {
  const result = Bout.undo(req.params.id);
  if (!result) return res.status(404).json({ error: 'Nothing to undo' });
  const { bout: b, next } = result;
  emitBoutUpdated(b, next);
  res.json(b);
});

// Swap which side each fencer stands on — referee override (FIE t.22).
// Refused once the bout is finished; undo it first.
router.post('/:id/swap-sides', (req, res) => {
  try {
    const b = Bout.swapSides(req.params.id);
    emitBoutUpdated(b, null);
    // Keep a connected apparatus in sync — same requirement as an
    // apparatus-initiated swap, just the other direction (docs/level2.md §15).
    try { OPP2.notifyBoutSwapped(b.id); }
    catch (err) { console.error('[bouts] OPP2 notifyBoutSwapped error:', err.message); }
    res.json(b);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});

module.exports = router;
