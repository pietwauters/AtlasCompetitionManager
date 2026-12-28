'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Serves api.js over HTTP: POST /<method> with a JSON array of arguments; answers
// { result } or { error }. On the web page for who is logged in (call), and on a local
// socket for the CMS (listen). The socket has no login, only file permissions, and offers
// just what the CMS shows as a warning: whoever takes over the CMS can't issue or revoke
// anything.
const fs   = require('fs');
const http = require('http');
const api  = require('./api');
const { METHODS } = require('./client');

const MAX_BODY = 64 * 1024;

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// null: too large or not JSON.
async function readJson(req) {
  if (req.body !== undefined) return req.body; // embedded: the CMS has read it already
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) return null;
  }
  try { return JSON.parse(raw || '[]'); } catch { return null; }
}

// operator: the name of who is logged in, recorded with a ticket.
async function call(method, req, res, operator) {
  if (req.method !== 'POST' || !Object.hasOwn(api, method)) return reply(res, 404, { error: 'Unknown method' });
  const args = await readJson(req);
  const isPlain = (a) => a === null || ['string', 'number', 'boolean'].includes(typeof a);
  if (!Array.isArray(args) || !args.every(isPlain)) return reply(res, 400, { error: 'Expected a JSON array of plain values' });
  if (operator && method === 'createTicket') args[2] = operator;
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
    const method = req.url.slice(1);
    if (!METHODS.includes(method)) return reply(res, 404, { error: 'Not available here: use the authenticator\'s own page' });
    return call(method, req, res).catch(() => res.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      if (!isPipe) fs.chmodSync(socketPath, 0o660); // the group may connect, others not
      resolve(server);
    });
  });
}

module.exports = { listen, call, readJson, reply };
