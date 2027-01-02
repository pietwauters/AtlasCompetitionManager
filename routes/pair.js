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

// The page that tells how to install the CA certificate (routes/certificate.js). Over http: a new
// device doesn't trust our https yet.
router.get('/certificate-qr', (req, res) => sendQr(res, `http://openpiste.local:${process.env.PORT || 3001}/install-cert.html`));

// Opens the e-scoresheet app, without a credential. HTTPS: it can't be installed otherwise.
const escoresheetUrl = `https://openpiste.local:${process.env.HTTPS_PORT || 3443}/escoresheet/`;
router.get('/escoresheet', (req, res) => res.redirect(escoresheetUrl));
router.get('/escoresheet-qr', (req, res) => sendQr(res, escoresheetUrl));

module.exports = router;
