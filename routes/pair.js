'use strict';
const express = require('express');
const QRCode  = require('qrcode');

const router = express.Router();

// Device-facing, deliberately public, no Atlas session. Nothing here holds or hands out a
// credential: that is on the authenticator's own page (routes/authenticator.js).

function sendQr(res, url) {
  QRCode.toBuffer(url, { width: 220, margin: 2 }, (err, buf) => {
    if (err) return res.status(500).json({ error: 'QR generation failed' });
    res.set('Content-Type', 'image/png');
    res.send(buf);
  });
}

// QR for the CA certificate download — encodes the plain-HTTP URL
// deliberately (see server.js's /ca.crt route), since a brand-new device
// has no reason yet to trust the HTTPS certificate this very CA signs.
router.get('/ca-qr', (req, res) => {
  const httpPort = process.env.PORT || 3001;
  sendQr(res, `http://openpiste.local:${httpPort}/ca.crt`);
});

// Opens the e-scoresheet app, without a credential. HTTPS: it can't be installed otherwise.
const escoresheetUrl = `https://openpiste.local:${process.env.HTTPS_PORT || 3443}/escoresheet/`;
router.get('/escoresheet', (req, res) => res.redirect(escoresheetUrl));
router.get('/escoresheet-qr', (req, res) => sendQr(res, escoresheetUrl));

module.exports = router;
