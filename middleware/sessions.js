'use strict';
// Sessions, only where nobody on the network can read the cookie (docs/login-https-design.md).
// Two cookies: a browser never lets http touch a __Host- cookie, and an http cookie, which
// others may have read or planted, never counts on https.
const session     = require('express-session');
const SQLiteStore = require('../lib/sessionStore');
const { isSafe }  = require('./auth');

const options = (name, secure) => ({
  name,
  store:             new SQLiteStore(), // not shared: express-session keeps the cookie's options in it
  secret:            process.env.SESSION_SECRET || 'dev-secret-change-in-production',
  resave:            false,
  saveUninitialized: false,
  cookie:            { httpOnly: true, sameSite: 'lax', secure, maxAge: 12 * 60 * 60 * 1000 },
});
const overHttps = session(options('__Host-atlas', true));
const overHttp  = session(options('atlas', false));

module.exports = (req, res, next) => {
  if (req.secure) {
    return overHttps(req, res, (err) => {
      // A session number that was once sent over http: both kinds are in one table.
      if (err || !req.session.user || req.session.overHttps) return next(err);
      return req.session.regenerate(next);
    });
  }
  if (isSafe(req)) return overHttp(req, res, next);
  req.session = { destroy: (done) => done() }; // nobody is logged in here
  return next();
};
