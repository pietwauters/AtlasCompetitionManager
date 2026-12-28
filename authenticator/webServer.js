'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The authenticator's own page (docs/authenticator-step4-design.md), as a service: HTTPS
// with a certificate of its own CA, and a login. After the login it offers the functions
// of api.js, as the local socket does for the CMS.
const crypto = require('crypto');
const fs     = require('fs');
const https  = require('https');
const path   = require('path');
const Admin    = require('./admin');
const Identity = require('./identity');
const Password = require('./password');

const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 500;
const COOKIE = '__Host-authenticator';
const DAY_MS = 24 * 60 * 60 * 1000;

// Wrong passwords, over all visitors together: after LIMIT within WINDOW, one more try a
// minute. Sessions that exist are not affected.
const LIMIT = 10;
const WINDOW_MS = 10 * 60 * 1000;
const WAIT_MS = 60 * 1000;
const MAX_WAITING = 10;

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

const now = () => performance.now(); // not the clock, which can jump on a machine without RTC
const sessions = new Map(); // token → { name, until, version }

function openSession(name) {
  for (const [token, s] of sessions) if (s.until < now() || s.version !== Password.version()) sessions.delete(token);
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, { name, until: now() + SESSION_MS, version: Password.version() });
  return `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
}

function tokenOf(req) {
  return (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

function sessionOf(req) {
  const s = sessions.get(tokenOf(req));
  return s && s.until > now() && s.version === Password.version() ? s : null;
}

let failed = []; // times of wrong passwords
let queue = Promise.resolve();
let waiting = 0;

// One at a time, so that many tries at once can't get past the limit or use up the memory.
// Resolves to { ok } or { wait: seconds }.
function tryPassword(password) {
  if (waiting >= MAX_WAITING) return Promise.resolve({ wait: 5 });
  waiting++;
  const run = queue.then(async () => {
    failed = failed.filter((t) => t > now() - WINDOW_MS);
    const wait = failed.length < LIMIT ? 0 : failed.at(-1) + WAIT_MS - now();
    if (wait > 0) return { wait: Math.ceil(wait / 1000) };
    const ok = await Password.verify(password);
    if (!ok) {
      failed.push(now());
      console.warn(`[authenticator] wrong password on the web page (${failed.length} in 10 minutes)`);
    }
    return { ok };
  }).finally(() => { waiting--; });
  queue = run.catch(() => {});
  return run;
}

function refuse(res, result) {
  if (result.wait) return Admin.reply(res, 429, { error: `Too many wrong passwords. Try again in ${result.wait} seconds.` });
  return Admin.reply(res, 403, { error: 'Wrong password' });
}

const actions = {
  async '/session'(req, res) {
    Admin.reply(res, 200, { result: { name: sessionOf(req)?.name ?? null, hasPassword: !!Password.version() } });
  },
  async '/login'(req, res) {
    const { password, name } = await Admin.readJson(req) || {};
    if (typeof name !== 'string' || !name.trim()) return Admin.reply(res, 400, { error: 'Enter your name' });
    const result = await tryPassword(password);
    if (!result.ok) return refuse(res, result);
    res.setHeader('Set-Cookie', openSession(name.trim().slice(0, 60)));
    Admin.reply(res, 200, { result: true });
  },
  async '/logout'(req, res) {
    sessions.delete(tokenOf(req));
    Admin.reply(res, 200, { result: true });
  },
  // Logs out everybody else.
  async '/password'(req, res) {
    const session = sessionOf(req);
    if (!session) return Admin.reply(res, 401, { error: 'Log in first' });
    const { current, next } = await Admin.readJson(req) || {};
    const result = await tryPassword(current);
    if (!result.ok) return refuse(res, result);
    try { await Password.set(next); } catch (e) { return Admin.reply(res, 400, { error: e.message }); }
    console.log(`[authenticator] ${JSON.stringify(session.name)} changed the password of the web page`);
    res.setHeader('Set-Cookie', openSession(session.name));
    Admin.reply(res, 200, { result: true });
  },
};

async function handle(req, res) {
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  const { pathname } = new URL(req.url, 'https://localhost');

  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = files.get(pathname);
    if (!file) return Admin.reply(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' });
    return res.end(req.method === 'HEAD' ? undefined : file.body);
  }

  // Another site can't send this content type without asking first, and gets no permission.
  if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
    return Admin.reply(res, 400, { error: 'Expected a POST with JSON' });
  }
  if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) {
    return Admin.reply(res, 403, { error: 'Request from another site' });
  }
  res.setHeader('Cache-Control', 'no-store');
  if (Object.hasOwn(actions, pathname)) return actions[pathname](req, res);
  if (!pathname.startsWith('/api/')) return Admin.reply(res, 404, { error: 'Not found' });

  const session = sessionOf(req);
  if (!session) return Admin.reply(res, 401, { error: 'Log in first' });
  return Admin.call(pathname.slice('/api/'.length), req, res, session.name);
}

// Its own certificate, renewed while it runs.
async function listen(port) {
  const server = https.createServer(await Identity.ensureWeb(), (req, res) => {
    handle(req, res).catch((e) => {
      console.error('[authenticator] web page:', e.message);
      if (res.headersSent) res.destroy(); else Admin.reply(res, 500, { error: 'Internal error, see the log' });
    });
  });
  server.requestTimeout = 30000;
  server.maxConnections = 200;
  setInterval(() => {
    Identity.ensureWeb().then((c) => server.setSecureContext(c))
      .catch((e) => console.error('[authenticator] cannot renew the web page\'s certificate:', e.message));
  }, DAY_MS).unref();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  return server;
}

module.exports = { listen };
