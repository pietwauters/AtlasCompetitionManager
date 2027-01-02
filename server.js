'use strict';

require('./lib/env');

const fs       = require('fs');
const express  = require('express');
const https    = require('https');
const path     = require('path');
const { migrate } = require('./db/migrator');

migrate();

const Settings    = require('./services/settings');
const auth        = require('./middleware/auth');
const access      = require('./middleware/access');
const sessions    = require('./middleware/sessions');
const OPP2        = require('./lib/opp2Client');
const AuthenticatorLink = require('./lib/authenticatorLink');
console.log(`[authenticator] mode: ${AuthenticatorLink.mode}`);
if (AuthenticatorLink.embedded) AuthenticatorLink.embedded.CrlRenewal.start(); // the service does it itself
else require('./services/backup').clearOldSecrets();
const _brokerUrl = Settings.get('opp2_broker_url');
if (_brokerUrl && Settings.get('opp2_enabled') === '1') { // 0: an operator pressed Disconnect
  OPP2.connect(_brokerUrl)
    .then(() => console.log('[OPP2] Auto-connected on startup'))
    .catch(e => console.error('[OPP2] Auto-connect failed:', e.message));
}

const app  = express();
const PORT = process.env.PORT || 3001;

// These read their own body, after the login check, with room for a whole file.
const FILE_IMPORTS = new Set(['/api/fie/import', '/api/people/import']);
const unlessImport = (parse) => (req, res, next) => (FILE_IMPORTS.has(req.path) ? next() : parse(req, res, next));

app.use(unlessImport(express.json()));
app.use(express.urlencoded({ extended: false }));
app.use(unlessImport(express.text({ type: ['text/csv', 'text/plain'] })));

app.use(sessions);
app.use(auth.attach);
app.use(auth.requirePinChange);
app.get(['/login.html', '/change-pin.html'], auth.onlySafe);

// Open to everybody. All other pages come at the end of this file, behind the login.
const PUBLIC_DIR = path.join(__dirname, 'public');
for (const page of access.OPEN_PAGES) app.get(`/${page}`, (req, res) => res.sendFile(page, { root: PUBLIC_DIR }));
for (const dir of access.OPEN_FOLDERS) app.use(`/${dir}`, express.static(path.join(PUBLIC_DIR, dir)));
app.get('/favicon.ico', (req, res) => res.redirect('/img/atlas-favicon.svg'));
app.get('/scoresheet.html', (req, res) => // its name before 2026-12-30, on printed QR codes
  res.redirect(`/watch-scoresheet.html${new URL(req.originalUrl, 'http://localhost').search}`));

// Standalone e-scoresheet PWA — self-contained, no Atlas session/auth
// dependency, deliberately kept out of public/ (see docs/e-scoresheet-standalone-design.md).
app.use('/escoresheet', auth.onlyHttps, express.static(path.join(__dirname, 'escoresheet')));

// Public, unauthenticated, deliberately reachable over plain HTTP: a new
// device has no reason yet to trust the HTTPS certificate this very CA
// signs, so the download itself can't depend on that trust existing.
// How to install it is on the authenticator's own page.
app.get('/ca.crt', (req, res) => {
  res.set('Content-Type', 'application/x-x509-ca-cert');
  res.sendFile(path.join(__dirname, 'data', 'tls', 'ca.crt'));
});
app.use(require('./routes/certificate'));

// Auth routes (public — no role required)
app.use('/api/auth', require('./routes/auth'));

app.use('/api/public', require('./routes/public'));
app.use('/api/pair',   require('./routes/pair'));

// Everything below needs a login, also for reading.
app.use('/api', access.data);
// Before /api/competitions, where every change needs a director.
app.use('/api/competitions/:compId/checkin', auth.require('assistant'), require('./routes/checkin'));

// Middleware: pass GETs through (access.data has checked those); a minimum role for mutations.
function writeOnly(role) {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    return auth.require(role)(req, res, next);
  };
}

// API routes
app.use('/api/people',       writeOnly('assistant'), require('./routes/people'));
app.use('/api/clubs',        writeOnly('assistant'), require('./routes/clubs'));
app.use('/api/nocs',         writeOnly('assistant'), require('./routes/nocs'));
app.use('/api/age-categories', writeOnly('director'), require('./routes/ageCategories'));
app.use('/api/tournaments',  writeOnly('director'),  require('./routes/tournaments'));
app.use('/api/tournaments/:tid/referees',        writeOnly('director'), require('./routes/tournamentReferees'));
app.use('/api/schedule-plans', writeOnly('director'), require('./routes/schedulePlans'));
app.use('/api/competitions', writeOnly('director'),  require('./routes/competitions'));
app.use('/api/competitions/:compId/competitors', writeOnly('director'), require('./routes/competitors'));
app.use('/api/competitions/:compId/referees',    writeOnly('director'), require('./routes/competitionReferees'));
app.use('/api/competitions/:compId/phases',      writeOnly('director'), require('./routes/phases'));
app.use('/api/competitions/:compId/teams',       writeOnly('director'), require('./routes/teams'));
app.use('/api/phases', writeOnly('director'), require('./routes/phasesById'));
app.use('/api/pools',  writeOnly('director'), require('./routes/pools'));
app.use('/api/bouts',  writeOnly('director'), require('./routes/bouts'));
app.use('/api/rules',   require('./routes/rules'));
app.use('/api/formats', require('./routes/formats'));
app.use('/api/strips', writeOnly('director'), require('./routes/strips'));
app.use('/api/opp2',     writeOnly('director'), require('./routes/opp2'));
app.use('/api/settings', writeOnly('director'), require('./routes/settings'));
app.use('/api/backup',   auth.require('admin'), require('./routes/backup'));
app.use('/api/users',    auth.require('admin'), require('./routes/users'));
app.use('/api/wifi',     auth.require('admin'), require('./routes/wifi'));
app.use('/api/fie',    writeOnly('director'), require('./routes/fieImport'));
// Last: it mounts at the bare /api prefix, so it would catch anything registered after it.
app.use('/api',        writeOnly('director'), require('./routes/teamMatches'));

app.use('/authenticator', require('./routes/authenticator'));
app.get('/pairing.html', (req, res) => res.redirect('/authenticator/')); // its address before

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/', access.home);
app.use(access.page, express.static(PUBLIC_DIR, { index: false }));

// Pages read every API answer as JSON; Express's own error page would leave them silent.
app.use('/api', (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const error = status === 413 ? 'This file is too large to import.' : status >= 500 ? 'Internal error, see the log.' : err.message;
  res.status(status).json({ error });
});

function listenHttp() {
  app.listen(PORT, () => {
    console.log(`Atlas Competition Manager — http://localhost:${PORT}`);
  });
}

// The open pages also work over http, logging in only over https (docs/login-https-design.md).
// So https comes first: once http answers, it has to know whether there is an https.
// scripts/generate-tls-cert.sh makes the certificate; install.sh runs it.
const HTTPS_PORT = process.env.HTTPS_PORT || 3443;
const TLS_DIR = path.join(__dirname, 'data', 'tls');
let httpsServer = null;
const readCertificate = () => ({
  key:  fs.readFileSync(path.join(TLS_DIR, 'server.key')),
  cert: fs.readFileSync(path.join(TLS_DIR, 'server.crt')),
});
try {
  httpsServer = https.createServer(readCertificate(), app);
} catch (err) {
  console.warn(`[TLS] No usable certificate (${err.message}): no HTTPS, so others on the network can read the PINs.`);
  console.warn('[TLS] Run ./scripts/generate-tls-cert.sh and restart Atlas.');
}
if (httpsServer) {
  // The authenticator renews it while Atlas runs. Open connections are not affected.
  setInterval(() => {
    try { httpsServer.setSecureContext(readCertificate()); } catch (err) { console.warn('[TLS] Cannot read the certificate again:', err.message); }
  }, 60 * 60 * 1000).unref();
  httpsServer.listen(HTTPS_PORT, () => {
    app.locals.httpsPort = Number(HTTPS_PORT);
    console.log(`Atlas Competition Manager — https://openpiste.local:${HTTPS_PORT}`);
    listenHttp();
  });
} else {
  listenHttp();
}
