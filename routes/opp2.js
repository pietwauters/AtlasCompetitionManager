'use strict';
const express                = require('express');
const OPP2                   = require('../lib/opp2Client');
const { api: Authenticator } = require('../lib/authenticatorLink');
const Settings               = require('../services/settings');
const Pipeline               = require('../services/pipeline');
const CardReason             = require('../services/cardReasons');
const BoutDurationStandards  = require('../services/boutDurationStandards');
const SSE                    = require('../lib/sse');
const auth                   = require('../middleware/auth');

const adminOnly = auth.require('admin');

const router = express.Router();

// ── Broker settings ──────────────────────────────────────────────────────────

router.get('/settings', (req, res) => {
  res.json({
    broker_url:           Settings.get('opp2_broker_url'),
    effective_broker_url: Settings.effectiveBrokerUrl(),
    enabled:              Settings.get('opp2_enabled') === '1',
    auto_next_on_end:     Settings.get('opp2_auto_next_on_end') === '1',
  });
});

router.put('/settings', adminOnly, (req, res) => {
  const { broker_url, enabled, auto_next_on_end } = req.body;
  if (broker_url       !== undefined) Settings.set('opp2_broker_url', broker_url);
  if (enabled          !== undefined) Settings.set('opp2_enabled', enabled ? '1' : '0');
  if (auto_next_on_end !== undefined) Settings.set('opp2_auto_next_on_end', auto_next_on_end ? '1' : '0');
  res.json({ ok: true });
});

// ── Connection control ───────────────────────────────────────────────────────

router.get('/status', async (req, res) => {
  // The piste status must not depend on the authenticator being up.
  const crl = await Authenticator.crlStatus().catch(() => null);
  res.json({ ...OPP2.status(), crl });
});

router.get('/piste-events', (req, res) => {
  SSE.subscribe('__strips__', res);
});

// "Refresh CRL now" — admin.html's button next to the CRL-staleness warning.
// See authenticator/provisioning.js's pushCrlToBroker() for what this actually runs
// and why it needs a scoped sudoers grant to work outside a manual terminal.
router.post('/crl/refresh', adminOnly, async (req, res) => {
  try {
    const result = await Authenticator.pushCrl();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(e.status === 503 ? 503 : 500).json({ error: e.message });
  }
});

router.post('/connect', adminOnly, async (req, res) => {
  const url = req.body?.broker_url || Settings.get('opp2_broker_url');
  try {
    await OPP2.connect(url);
    Settings.set('opp2_enabled', '1');
    Settings.set('opp2_broker_url', url);
    res.json({ ok: true, broker_url: url });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/disconnect', adminOnly, (req, res) => {
  OPP2.disconnect();
  Settings.set('opp2_enabled', '0');
  res.json({ ok: true });
});

// ── Pipeline CRUD ────────────────────────────────────────────────────────────

// All strips with pipelines (used by admin page)
router.get('/pipeline', (req, res) => {
  res.json(Pipeline.findAllStrips());
});

// "Clear the entire schedule" — every strip's queue, system-wide, real and
// virtual/planned slots alike. adminOnly on top of the router's own
// director-level gate: this is destructive and irreversible, same
// extra-caution treatment already given to /connect and /disconnect above.
router.delete('/pipeline', adminOnly, (req, res) => {
  res.json(Pipeline.clearAll());
});

// Slots for a specific strip
router.get('/pipeline/strip/:stripId', (req, res) => {
  res.json(Pipeline.findByStrip(req.params.stripId));
});

// DE slots for a specific phase — used by de.html to show round assignments
router.get('/pipeline/phase/:phaseId', (req, res) => {
  res.json(Pipeline.findByPhase(req.params.phaseId));
});

// Referee schedule (derived view)
router.get('/pipeline/referee/:refereeId', (req, res) => {
  res.json(Pipeline.findAllForReferee(req.params.refereeId));
});

// Fencer schedule for a competition (used by the kiosk fencer display)
router.get('/pipeline/competition/:compId/fencers', (req, res) => {
  res.json(Pipeline.fencersForCompetition(req.params.compId));
});

// Add a slot to a strip's pipeline
router.post('/pipeline/strip/:stripId', (req, res) => {
  try {
    const slot = Pipeline.addSlot(req.params.stripId, req.body);
    res.status(201).json(slot);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Update a slot (scheduled_start, minutes_per_bout, referee_id, status,
// and optionally referee2_id, video_assistant_id, assessor1_id, assessor2_id)
router.patch('/pipeline/slots/:id', (req, res) => {
  try {
    const slot = Pipeline.updateSlot(req.params.id, req.body);
    if (!slot) return res.status(404).json({ error: 'Slot not found' });
    res.json(slot);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});

// Reorder a slot (move up or down)
router.post('/pipeline/slots/:id/reorder', (req, res) => {
  const { direction } = req.body;
  if (direction !== 'up' && direction !== 'down')
    return res.status(400).json({ error: 'direction must be up or down' });
  const ok = Pipeline.reorder(req.params.id, direction);
  if (!ok) return res.status(404).json({ error: 'Cannot move slot in that direction' });
  res.json({ ok: true });
});

// Reorder all pending slots on a strip in one shot
router.post('/pipeline/strip/:stripId/reorder', (req, res) => {
  const { ordered_ids } = req.body;
  if (!Array.isArray(ordered_ids) || !ordered_ids.length)
    return res.status(400).json({ error: 'ordered_ids array required' });
  Pipeline.batchReorder(req.params.stripId, ordered_ids);
  res.json({ ok: true });
});

// Move a slot to a different strip (appended at end of new strip's pipeline).
// docs/level2.md §17 "Piste transfer" — if the slot is active, the DB move
// alone isn't enough: the old piste's OPP2 assignment must be cleared and the
// new piste seeded with the current record/fencers/match/score/clock/uw2f,
// or a connected apparatus/scoresheet on either piste is left showing stale
// or missing state.
router.post('/pipeline/slots/swap', (req, res) => {
  const { slot_a, slot_b } = req.body;
  if (!slot_a || !slot_b) return res.status(400).json({ error: 'slot_a and slot_b required' });
  try {
    res.json(Pipeline.swapPoolSlots(slot_a, slot_b));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.post('/pipeline/slots/:id/move-strip', (req, res) => {
  const { strip_id } = req.body;
  if (!strip_id) return res.status(400).json({ error: 'strip_id required' });
  const before = Pipeline.findById(req.params.id);
  if (!before) return res.status(404).json({ error: 'Slot not found' });
  const wasActive  = before.status === 'active';
  const oldStripId = before.strip_id;

  const slot = Pipeline.moveToStrip(req.params.id, strip_id);
  if (!slot) return res.status(404).json({ error: 'Slot not found' });

  if (wasActive && oldStripId !== slot.strip_id) OPP2.transferActiveSlot(oldStripId, slot);
  res.json(slot);
});

// Delete a slot
router.delete('/pipeline/slots/:id', (req, res) => {
  const ok = Pipeline.deleteSlot(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Slot not found' });
  res.json({ ok: true });
});

// Card reasons for the current bout on a piste (read by the scoresheet page)
router.get('/piste/:pisteId/card-reasons', (req, res) => {
  res.json(CardReason.findByPiste(req.params.pisteId));
});

// Bout duration standards (defaults + observed averages)
router.get('/bout-standards', (req, res) => {
  res.json(BoutDurationStandards.getAll());
});

router.patch('/bout-standards/:weapon/:gender/:phase_type', adminOnly, (req, res) => {
  const { weapon, gender, phase_type } = req.params;
  const { minutes_per_bout } = req.body;
  if (!minutes_per_bout || minutes_per_bout < 1)
    return res.status(400).json({ error: 'minutes_per_bout must be >= 1' });
  BoutDurationStandards.setDefault(weapon, gender, phase_type, minutes_per_bout);
  res.json({ ok: true });
});

router.post('/bout-standards/:weapon/:gender/:phase_type/reset', adminOnly, (req, res) => {
  const { weapon, gender, phase_type } = req.params;
  BoutDurationStandards.resetObserved(weapon, gender, phase_type);
  res.json({ ok: true });
});

module.exports = router;
