'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The CMS's side of the local socket (admin.js): an object with the same async
// functions as api.js. Requires nothing else from the authenticator, so the CMS process
// never opens its database or its CA.
const http = require('http');

const TIMEOUT_MS = 30000; // pushing the CRL may restart the broker

const METHODS = [
  'createTicket', 'listTickets', 'listCertificates', 'revokeCertificate', 'purgeRevokedCertificates',
  'slotStats', 'listReusedCodes', 'closeReusedCode', 'presence', 'takeOver', 'caFingerprint',
  'assignCredential', 'listCredentials', 'revealCredential', 'revokeCredential', 'purgeRevokedCredentials',
  'createPoolBatch', 'poolStats', 'crlStatus', 'pushCrl',
];

function call(socketPath, method, args) {
  return new Promise((resolve, reject) => {
    const unavailable = (why) => reject(Object.assign(
      new Error(`The authenticator service does not answer (${why})`), { status: 503 }
    ));
    const body = JSON.stringify(args.map((a) => (a === undefined ? null : a)));
    const req = http.request({
      socketPath, path: `/${method}`, method: 'POST', timeout: TIMEOUT_MS,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('error', (e) => unavailable(e.message));
      res.on('end', () => {
        let data;
        try { data = JSON.parse(raw); } catch { return unavailable('unreadable answer'); }
        if (res.statusCode === 200) resolve(data.result);
        else reject(Object.assign(new Error(data.error), { status: res.statusCode }));
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => unavailable(e.code || e.message));
    req.end(body);
  });
}

function connect(socketPath) {
  return Object.fromEntries(METHODS.map((m) => [m, (...args) => call(socketPath, m, args)]));
}

module.exports = { connect, METHODS };
