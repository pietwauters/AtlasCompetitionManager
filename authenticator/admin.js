'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Serves api.js over HTTP on a local socket: POST /<method> with a JSON array of
// arguments; answers { result } or { error }. Who may open the socket is decided by its
// file permissions, so there is no login here: the CMS has already checked its operator.
const fs   = require('fs');
const http = require('http');
const api  = require('./api');

const MAX_BODY = 64 * 1024;

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const method = req.url.slice(1);
  if (req.method !== 'POST' || !Object.hasOwn(api, method)) return reply(res, 404, { error: 'Unknown method' });
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) return reply(res, 413, { error: 'Request too large' });
  }
  let args;
  try { args = JSON.parse(raw || '[]'); } catch { args = null; }
  const isPlain = (a) => a === null || ['string', 'number', 'boolean'].includes(typeof a);
  if (!Array.isArray(args) || !args.every(isPlain)) return reply(res, 400, { error: 'Expected a JSON array of plain values' });
  try {
    const result = await api[method](...args.map((a) => (a === null ? undefined : a)));
    reply(res, 200, { result: result === undefined ? null : result });
  } catch (e) {
    console.error(`[authenticator] ${method} failed:`, e.message);
    reply(res, 400, { error: e.message });
  }
}

function listen(socketPath) {
  const isPipe = socketPath.startsWith('\\\\');
  if (!isPipe) fs.rmSync(socketPath, { force: true }); // left behind by a crash
  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      if (!isPipe) fs.chmodSync(socketPath, 0o660); // the group may connect, others not
      resolve(server);
    });
  });
}

module.exports = { listen };
