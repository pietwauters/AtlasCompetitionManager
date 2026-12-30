'use strict';
const express = require('express');
const Backup  = require('../services/backup');
const { isPrivate } = require('../middleware/auth');

const router = express.Router();

// Not readable on the network: it holds personal data.
router.get('/', (req, res) => {
  if (!isPrivate(req)) {
    const port = req.app.locals.httpsPort;
    if (!port) return res.status(409).json({ error: 'Atlas has no HTTPS here. On its machine, run: node scripts/backup-atlas.js' });
    return res.redirect(`https://${req.hostname}:${port}/api/backup`);
  }
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${Backup.fileName()}"`,
    'Cache-Control': 'no-store',
  });
  return res.send(Backup.create());
});

module.exports = router;
