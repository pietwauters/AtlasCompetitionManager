'use strict';
// Tries every page and every address with data, without a login and with each role
// (docs/login-required-design.md, chapter 7). The addresses come from the program itself, so
// a new one can't be forgotten: unless it is in OPEN below, it has to be refused.
// Works on a temporary copy with its own database. Usage: node scripts/check-access.js
const { execFileSync, spawnSync } = require('child_process');
const fs   = require('fs');
const http = require('http');
const os   = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// On purpose not taken from middleware/access.js: a mistake there has to show up here.
const OPEN_FILES = ['login.html', 'secure-login.html', 'install-escoresheet.html',
  'kiosk-fencers.html', 'kiosk-officials.html', 'results.html', 'team-results.html', 'watch-scoresheet.html'];
const OPEN = [/^GET \/api\/public\//, /^GET \/api\/pair\//, /^(GET|POST|PATCH) \/api\/auth\//,
  /^GET \/(ca\.crt|health|favicon\.ico|scoresheet\.html|pairing\.html|install-cert\.html|certificate)$/];
const ASSISTANT_FILES = ['people.html', 'clubs.html', 'checkin.html', 'referee-checkin.html', 'change-pin.html'];
const ASSISTANT = [/^\w+ \/api\/(people|clubs|nocs)(\/|$)/, /^GET \/api\/competitions(\/active|\/1\/(competitors|referees))?$/,
  /^(PUT|POST) \/api\/competitions\/1\/checkin\//];
const DETOURS = ['/js/../pool.html', '/js/%2e%2e/pool.html', '/js/..%2fpool.html', '/%70ool.html', '//pool.html',
  '/css/..%2f..%2fpackage.json', '/manual/../people.html', '/results.html/../pool.html', '/POOL.html', '/pool.html/',
  '/api/public/../people', '/api/pair/..%2fpeople', '/API/people', '/api//people', '/api/people/'];
const BIRTH = '1987-06-05';

function parent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-access-'));
  try {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
    for (const f of files.split('\n').filter((f) => f && !/^docs\//.test(f) && fs.existsSync(path.join(ROOT, f)))) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
    }
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
    const env = { ...process.env, AUTHENTICATOR: 'embedded', SESSION_SECRET: 'test' };
    const r = spawnSync(process.execPath, ['scripts/check-access.js', '--inside'], { cwd: dir, env, encoding: 'utf8', timeout: 120000 });
    const lines = (r.stdout || '').split('\n').filter((l) => /^(FAIL|access:)/.test(l));
    if (lines.length) console.log(lines.join('\n'));
    if (r.status !== 0 && !lines.length) console.log(`FAIL: could not run\n${r.stdout}\n${r.stderr}`);
    process.exitCode = r.status === 0 && !lines.some((l) => l.startsWith('FAIL')) ? 0 : 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function inside() {
  // Note every router with its address, and keep the program from opening its own ports.
  const express = require('express');
  const mounted = [];
  const { use } = express.application;
  let app;
  express.application.use = function (...args) {
    if (typeof args[0] === 'string') for (const h of args.slice(1)) if (h?.stack) mounted.push([args[0], h]);
    return use.apply(this, args);
  };
  express.application.listen = function () { app = this; };
  require('../server.js');

  const db = require('../db');
  const User = require('../services/users');
  const run = (sql, ...p) => db.prepare(sql).run(...p).lastInsertRowid;
  const tid = run("INSERT INTO tournaments (name) VALUES ('T')");
  const comp = run("INSERT INTO competitions (tournament_id, name, weapon, gender) VALUES (?, 'C', 'foil', 'M')", tid);
  const person = run('INSERT INTO people (first_name, last_name, date_of_birth) VALUES (?,?,?)', 'A', 'B', BIRTH);
  run('INSERT INTO competitors (competition_id, person_id, first_name, last_name, date_of_birth, checked_in) VALUES (?,?,?,?,?,1)', comp, person, 'A', 'B', BIRTH);
  const accounts = {};
  for (const role of ['referee', 'assistant', 'director', 'admin']) {
    accounts[role] = User.create({ username: `u-${role}`, role });
    db.prepare('UPDATE users SET force_pin_change = 0 WHERE username = ?').run(`u-${role}`);
  }

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const ask = (method, url, cookie, body) => new Promise((resolve, reject) => {
    const req = http.request({ agent: false, host: '127.0.0.1', port, method, path: url, headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) } }, (res) => {
      const done = (text) => { resolve({ status: res.statusCode, to: res.headers.location || '', cookie: res.headers['set-cookie'], text }); };
      if (/event-stream/.test(res.headers['content-type'] || '')) { done(''); return res.destroy(); }
      let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => done(text));
    });
    req.on('error', (e) => reject(new Error(`${method} ${url}: ${e.message}`)));
    req.end(body ? JSON.stringify(body) : method === 'GET' ? undefined : '{}');
  });

  const all = [];
  for (const [base, router] of mounted) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const m of Object.keys(layer.route.methods)) {
        for (const p of [layer.route.path].flat()) {
          all.push([m.toUpperCase(), (base + (p === '/' ? '' : p)).replace(/:\w+/g, '1')]);
        }
      }
    }
  }
  for (const layer of app.router.stack) if (layer.route) for (const p of [layer.route.path].flat()) all.push(['GET', p]);
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) if (/\.\w+$/.test(f)) all.push(['GET', `/${f}`]);
  const urls = [...new Map(all.map((a) => [a.join(' '), a])).values()];

  let checks = 0, fails = 0;
  const check = (ok, what) => { checks++; if (!ok) { fails++; console.log(`FAIL: ${what}`); } };
  const refused = (r) => r.status === 401 || r.status === 403 || (r.status === 302 && r.to.startsWith('/login.html'));
  const isOpen = (m, u) => u === '/' || OPEN.some((o) => o.test(`${m} ${u}`)) || OPEN_FILES.includes(u.slice(1));

  check(urls.length > 150, `only ${urls.length} addresses found: the program is no longer read correctly`);
  for (const [m, u] of urls) {
    const r = await ask(m, u);
    if (isOpen(m, u)) check(!refused(r) || u === '/' || u.startsWith('/api/auth/'), `${m} ${u} should be open, is ${r.status}`);
    else check(refused(r), `${m} ${u} is open without a login (${r.status})`);
    if (isOpen(m, u)) check(!r.text.includes(BIRTH.slice(0, 4)), `${m} ${u} shows a date of birth`);
  }
  for (const u of DETOURS) {
    const r = await ask('GET', u);
    check(r.status !== 200, `${u} gives a page without a login`);
  }

  for (const role of ['referee', 'assistant', 'director', 'admin']) {
    const login = await ask('POST', '/api/auth/login', null, { token: `u-${role}`, pin: accounts[role].plainPin });
    const cookie = login.cookie?.[0].split(';')[0];
    check(login.status === 200 && cookie, `${role} can't log in (${login.status})`);
    for (const [m, u] of urls) {
      if (isOpen(m, u)) continue;
      const assistant = ASSISTANT.some((a) => a.test(`${m} ${u}`)) || ASSISTANT_FILES.includes(u.slice(1));
      if (m !== 'GET' && (role === 'director' || role === 'admin')) continue; // would really happen, also outside this copy
      const adminOnly = u === '/admin.html' || /^\/api\/(backup|users|wifi)(\/|$)/.test(u);
      if (/^\/api\/(backup|wifi)/.test(u) && role === 'admin') continue; // slow, or changes the machine
      const may = role === 'admin' || (role === 'director' && !adminOnly)
        || (role === 'assistant' && assistant) || (role === 'referee' && u === '/change-pin.html');
      const r = await ask(m, u, cookie);
      check(refused(r) !== may, `${role}: ${m} ${u} is ${r.status}, should be ${may ? 'allowed' : 'refused'}`);
    }
  }
  const { closed, open } = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.html'))
    .reduce((o, f) => { o[OPEN_FILES.includes(f) ? 'open' : 'closed'].push(f); return o; }, { closed: [], open: [] });
  const has = (f) => fs.readFileSync(path.join(ROOT, 'public', f), 'utf8').includes('/js/session-end.js');
  for (const f of closed) check(has(f), `${f} lacks /js/session-end.js`);
  for (const f of open) check(!has(f), `${f} is open, so it may not have /js/session-end.js`);

  console.log(`access: ${checks} checks on ${urls.length} addresses, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}

if (process.argv.includes('--inside')) inside().catch((e) => { console.log(`FAIL: ${e.stack}`); process.exit(1); });
else parent();
