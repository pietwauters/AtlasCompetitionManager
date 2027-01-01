'use strict';
// Who may open which page and which data (docs/login-required-design.md). Everything is closed
// unless it is named here as open, so a page or route that somebody adds later starts closed.
const path = require('path');
const auth = require('./auth');

// Without a login, also over http. Served by name, never by looking up what the visitor typed.
const OPEN_PAGES = [
  'login.html', 'secure-login.html', 'install-cert.html', 'install-escoresheet.html',
  'kiosk-fencers.html', 'kiosk-officials.html', 'results.html', 'team-results.html',
  'watch-scoresheet.html',
];
// Each is served as a folder of its own: /js/../pool.html can't leave it.
const OPEN_FOLDERS = ['css', 'js', 'img', 'manual'];

const PAGE_ROLES = {
  'admin.html': 'admin',
  'people.html': 'assistant', 'clubs.html': 'assistant',
  'checkin.html': 'assistant', 'referee-checkin.html': 'assistant',
  'change-pin.html': 'referee',
};
// What the assistant's pages use. Anything else under /api needs a director.
const ASSISTANT_DATA = [
  /^\/(people|clubs|nocs)(\/|$)/,
  /^\/competitions\/\d+\/checkin\//,
  /^\/competitions(\/active|\/\d+\/(competitors|referees))?\/?$/,
];
const HOME = { admin: '/index.html', director: '/index.html', assistant: '/checkin.html', referee: '/results.html' };

function pageName(req) {
  try { return path.posix.normalize(decodeURIComponent(req.path)).replace(/^\/+/, '').toLowerCase(); }
  catch { return ''; }
}

const Access = {
  OPEN_PAGES,
  OPEN_FOLDERS,

  home(req, res) {
    res.redirect(HOME[req.session.user?.role] || '/login.html');
  },

  page(req, res, next) {
    return auth.require(PAGE_ROLES[pageName(req)] || 'director')(req, res, next);
  },

  // Before every route. What a role may change is limited further per route, in server.js.
  data(req, res, next) {
    return auth.require(ASSISTANT_DATA.some((r) => r.test(req.path)) ? 'assistant' : 'director')(req, res, next);
  },
};

module.exports = Access;
