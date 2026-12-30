'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The page's files and the checks that both ways of serving it share: webServer.js, as a
// service with its own login, and embedded(), inside a CMS that has its own.
const fs    = require('fs');
const path  = require('path');
const Admin = require('./admin');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const WEB_DIR = path.join(__dirname, 'web');
const files = new Map(fs.readdirSync(WEB_DIR).filter((f) => TYPES[path.extname(f)]).map((f) => [
  f === 'index.html' ? '/' : `/${f}`,
  { type: TYPES[path.extname(f)], body: fs.readFileSync(path.join(WEB_DIR, f)) },
]));

const HEADERS = {
  // unsafe-eval: Alpine evaluates the expressions in the page's own attributes.
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// Answers a request for a file, or one that is not acceptable. True: there is nothing
// left to do. False: a POST with JSON from the page itself. scheme: 'http' or 'https'.
function handled(pathname, req, res, scheme) {
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = files.get(pathname);
    if (!file) { Admin.reply(res, 404, { error: 'Not found' }); return true; }
    res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : file.body);
    return true;
  }
  // Another site can't send this content type without asking first, and gets no permission.
  if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
    Admin.reply(res, 400, { error: 'Expected a POST with JSON' });
    return true;
  }
  if (req.headers.origin && req.headers.origin !== `${scheme}://${req.headers.host}`) {
    Admin.reply(res, 403, { error: 'Request from another site' });
    return true;
  }
  res.setHeader('Cache-Control', 'no-store');
  return false;
}

// Inside a CMS, which has already checked that its operator may do this. req.url is
// relative to where the CMS serves the page.
//   operator  the operator's name
//   home      the CMS's own page to go back to
//   commands  { access, acl, addSlots, addCredentials, backup }: what to run on the broker's machine
async function embedded(req, res, { operator, home, commands }) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (handled(pathname, req, res, req.socket.encrypted ? 'https' : 'http')) return undefined;
  if (pathname === '/session') {
    return Admin.reply(res, 200, { result: { name: operator, hasPassword: true, home, commands } });
  }
  if (!pathname.startsWith('/api/')) return Admin.reply(res, 404, { error: 'Not found' });
  return Admin.call(pathname.slice('/api/'.length), req, res, operator);
}

module.exports = { handled, embedded };
