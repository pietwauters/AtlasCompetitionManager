'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The one password for the authenticator's own page, as a scrypt hash in its database. Set
// on the broker machine (cli.js), so the first visitor of the page can't choose it.
const crypto = require('crypto');
const { promisify } = require('util');
const db = require('./db');

const scrypt = promisify(crypto.scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MIN_LENGTH = 10;
const MAX_LENGTH = 200;

const stmtGet = db.prepare("SELECT value FROM authenticator_meta WHERE name = 'web_password'");
const stmtSet = db.prepare(`
  INSERT INTO authenticator_meta (name, value) VALUES ('web_password', ?)
  ON CONFLICT (name) DO UPDATE SET value = excluded.value
`);

const hash = async (password, salt) => (await scrypt(password.normalize('NFC'), salt, 32, COST)).toString('hex');

module.exports = {
  // Changes with every new password; undefined when none has been set. A session is only
  // valid as long as this is the same.
  version() { return stmtGet.get()?.value; },

  async set(password) {
    if (typeof password !== 'string' || password.length < MIN_LENGTH || password.length > MAX_LENGTH) {
      throw new Error(`The password must have ${MIN_LENGTH} to ${MAX_LENGTH} characters`);
    }
    const salt = crypto.randomBytes(16).toString('hex');
    stmtSet.run(`${salt}:${await hash(password, salt)}`);
  },

  async verify(password) {
    const stored = stmtGet.get()?.value;
    if (!stored || typeof password !== 'string' || password.length > MAX_LENGTH) return false;
    const [salt, expected] = stored.split(':');
    return crypto.timingSafeEqual(Buffer.from(await hash(password, salt), 'hex'), Buffer.from(expected, 'hex'));
  },
};
