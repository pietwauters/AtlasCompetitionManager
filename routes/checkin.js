'use strict';
// Check-in, also for an assistant: present or not, and nothing else about the entry.
const express            = require('express');
const Competitor         = require('../services/competitors');
const CompetitionReferee = require('../services/competitionReferees');

const router = express.Router({ mergeParams: true });

const PRESENCE = {
  present:   { checked_in: 1, status: 'active' },
  withdrawn: { checked_in: 0, status: 'withdrawn' },
  unknown:   { checked_in: 0, status: 'active' },
};

router.put('/fencers/:cid', (req, res) => {
  const fields = Object.hasOwn(PRESENCE, req.body?.presence) ? PRESENCE[req.body.presence] : null;
  if (!fields) return res.status(400).json({ error: 'presence must be present, withdrawn or unknown' });
  const c = Competitor.findById(req.params.cid);
  if (!c || c.competition_id !== Number(req.params.compId)) return res.status(404).json({ error: 'Competitor not found' });
  res.json(Competitor.update(req.params.cid, fields));
});

router.post('/referees/checkin-all', (req, res) => {
  res.json({ checkedIn: CompetitionReferee.checkInAll(req.params.compId) });
});

router.post('/referees/checkout-all', (req, res) => {
  CompetitionReferee.checkOutAll(req.params.compId);
  res.json({ ok: true });
});

router.post('/referees/:refereeId/checkin', (req, res) => {
  CompetitionReferee.checkIn(req.params.compId, req.params.refereeId);
  res.json({ ok: true });
});

router.post('/referees/:refereeId/checkout', (req, res) => {
  CompetitionReferee.checkOut(req.params.compId, req.params.refereeId);
  res.json({ ok: true });
});

module.exports = router;
