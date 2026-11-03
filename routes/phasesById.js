'use strict';
// Shortcut routes that access phases directly by ID without needing :compId.
// Used by phase.html and pool.html which only know the phase/pool ID.
const express   = require('express');
const Phase     = require('../services/phases');
const Pool      = require('../services/pools');
const SSE       = require('../lib/sse');
const DeLayout  = require('../services/deLayout');
const PoolRefereeAssignment = require('../services/poolRefereeAssignment');
const PoolFlights = require('../services/poolFlights');

const router = express.Router();

router.get('/:id/events', (req, res) => {
  SSE.subscribe(req.params.id, res);
});

router.get('/:id', (req, res) => {
  const p = Phase.findById(req.params.id);
  if (!p) return res.status(404).json({ error: 'Phase not found' });
  res.json(p);
});

router.get('/:id/rankings', (req, res) => {
  res.json(Phase.calculateRankings(req.params.id));
});

router.get('/:id/pools', (req, res) => {
  res.json(Pool.findByPhase(req.params.id));
});

// Auto-assign a referee to every pool in this phase (FIE t.50.1-2: drawing
// lots, avoiding a nationality/club conflict with the pool's fencers "if
// possible" per the competition's referee_separation setting).
router.post('/:id/auto-assign-referees', (req, res) => {
  try {
    res.json(PoolRefereeAssignment.autoAssign(req.params.id));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

const sharedPhaseIds = raw => (Array.isArray(raw) ? raw : []).map(Number).filter(Boolean);

router.get('/:id/flights', (req, res) => {
  try {
    const shared = String(req.query.shared || '').split(',').map(Number).filter(Boolean);
    res.json(PoolFlights.status(req.params.id, shared));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Proposes flights without saving: largest first, smaller pools spread over the
// later flights, then rearranged only if that gets cleaner referees.
router.post('/:id/flights/propose', (req, res) => {
  try {
    res.json(PoolFlights.propose(req.params.id, Number(req.body.pistes), sharedPhaseIds(req.body.shared_phase_ids)));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Body: { flights: [[pool_id, ...], ...], buffer_minutes }. An empty flights
// array clears the plan.
router.put('/:id/flights', (req, res) => {
  try {
    res.json(PoolFlights.save(req.params.id, req.body.flights, req.body.buffer_minutes));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// Freezes the flights once the schedule is published. Body: { locked: boolean }
router.post('/:id/flights/lock', (req, res) => {
  try {
    res.json(PoolFlights.setLocked(req.params.id, !!req.body.locked));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/:id/close', (req, res) => {
  try {
    const result = Phase.close(req.params.id, req.body?.method ? req.body : null);
    // Seeds a waiting DE skeleton (services/dePhases.js's createSkeleton) the
    // instant its dependency finishes — phase.html closes through this route,
    // not routes/phases.js's nested one, so this hook has to be wired here
    // too (previously only existed there; closing a pool phase from
    // phase.html silently never re-seeded a waiting DE skeleton).
    res.json({ ...result, de_skeletons_seeded: Phase.autoSeedSkeletonsIfAny(req.params.id) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.get('/:id/sections', (req, res) => {
  const result = DeLayout.buildSections(req.params.id);
  if (!result) return res.status(404).json({ error: 'Phase not found' });
  res.json(result);
});

router.post('/:id/simulate', (req, res) => {
  try {
    res.json(Phase.simulate(req.params.id));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

router.post('/:id/reopen', (req, res) => {
  try {
    Phase.reopen(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

module.exports = router;
