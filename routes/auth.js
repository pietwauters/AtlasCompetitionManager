'use strict';
const express = require('express');
const User    = require('../services/users');
const auth    = require('../middleware/auth');
const loginLimiter = require('../lib/loginLimiter');

const router = express.Router();

// Per account and address, so that somebody who guesses doesn't keep the user out. The
// second one is for guessing from many addresses.
const perAddress = loginLimiter(10);
const perAccount = loginLimiter(100);

// Answers the request itself when the PIN isn't right.
function checkPin(req, res, user, pin, message) {
  const key = `${user.id} ${req.socket.remoteAddress}`;
  const wait = Math.max(perAddress.wait(key), perAccount.wait(user.id));
  if (wait) {
    res.status(429).json({ error: `Too many wrong PINs. Try again in ${wait} seconds.` });
    return false;
  }
  if (User.verifyPin(user, pin)) {
    perAddress.clear(key);
    return true;
  }
  perAddress.fail(key);
  perAccount.fail(user.id);
  console.warn(`[auth] wrong PIN for ${JSON.stringify(user.username)} from ${req.socket.remoteAddress}`);
  res.status(401).json({ error: message });
  return false;
}

// POST /api/auth/login  { token, pin }
router.post('/login', (req, res, next) => {
  if (!auth.isSafe(req)) return res.status(403).json({ error: 'Logging in is only possible at the https address' });
  const { token, pin } = req.body;
  if (!token || !pin) return res.status(400).json({ error: 'token and pin required' });

  const user = User.findByToken(token) || User.findByUsername(token);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  if (!checkPin(req, res, user, pin, 'Invalid credentials')) return undefined;

  // A new session number: the old one may have been planted by somebody else.
  return req.session.regenerate((err) => {
    if (err) return next(err);
    User.recordLogin(user.id);
    req.session.user = { id: user.id, role: user.role, username: user.username };
    req.session.overHttps = req.secure;
    return res.json({
      ok:             true,
      role:           user.role,
      username:       user.username,
      forcePin:       user.force_pin_change === 1,
    });
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// GET /api/auth/me  — current session info
router.get('/me', (req, res) => {
  const connection = { private: auth.isPrivate(req), httpsPort: req.app.locals.httpsPort ?? null };
  if (!req.session.user) return res.json({ authenticated: false, ...connection });
  return res.json({ authenticated: true, ...req.session.user, ...connection });
});

// POST /api/auth/change-pin  { currentPin, newPin }
router.post('/change-pin', (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not logged in' });
  const { currentPin, newPin } = req.body;
  if (!currentPin || !newPin) return res.status(400).json({ error: 'currentPin and newPin required' });

  const user = User.findById(req.session.user.id);
  if (!checkPin(req, res, user, currentPin, 'Current PIN incorrect')) return undefined;

  const pin = String(newPin);
  if (pin.length < 6 || !/^\d+$/.test(pin)) return res.status(400).json({ error: 'PIN must be at least 6 digits' });

  User.changePin(user.id, pin);
  res.json({ ok: true });
});

module.exports = router;
