'use strict';
// Data for the pages that need no login. Only reading: never add anything here that changes something.
const express    = require('express');
const PublicView = require('../services/publicView');
const SSE        = require('../lib/sse');

const router = express.Router();

router.get('/competitions', (req, res) => res.json(PublicView.competitions()));

router.get('/competitions/:id', (req, res) => {
  const c = PublicView.competition(req.params.id);
  if (!c) return res.status(404).json({ error: 'Competition not found' });
  res.json(c);
});

router.get('/competitions/:id/results', (req, res) => {
  try {
    res.json(PublicView.results(req.params.id));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.get('/competitions/:id/team-results', (req, res) => res.json(PublicView.teamResults(req.params.id)));
router.get('/competitions/:id/schedule', (req, res) => res.json(PublicView.fencerSchedule(req.params.id)));

// Only says that there are new results; the page then asks for them.
router.get('/competitions/:id/updates', (req, res) => SSE.subscribe('comp_' + req.params.id, res));

router.get('/officials', (req, res) => res.json(PublicView.officialSchedule()));
router.get('/broker', (req, res) => res.json({ host: PublicView.brokerHost() }));

module.exports = router;
