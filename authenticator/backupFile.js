'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// The format of the authenticator's backup: one line of JSON that anyone can read (what it
// is, when it was made), then the encrypted contents. Changing that line or the contents
// makes it unreadable. Node only: a venue may have no internet to install a program.
const crypto = require('crypto');
const { promisify } = require('util');
const zlib   = require('zlib');

const FORMAT = 'openpiste-authenticator-backup';
const VERSION = 1;
const MIN_PASSWORD = 10;
const COST = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

const scrypt = promisify(crypto.scrypt);
const keyOf = (password, salt) => scrypt(password.normalize('NFC'), Buffer.from(salt, 'hex'), 32, COST);

// contents: an object of Buffers and strings
async function seal(contents, password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new Error(`The password must have at least ${MIN_PASSWORD} characters`);
  }
  const head = {
    format: FORMAT, version: VERSION, createdAt: new Date().toISOString(),
    salt: crypto.randomBytes(16).toString('hex'), iv: crypto.randomBytes(12).toString('hex'),
  };
  const line = Buffer.from(`${JSON.stringify(head)}\n`);
  const cipher = crypto.createCipheriv('aes-256-gcm', await keyOf(password, head.salt), Buffer.from(head.iv, 'hex'));
  cipher.setAAD(line);
  const plain = zlib.gzipSync(JSON.stringify(Object.fromEntries(
    Object.entries(contents).map(([k, v]) => [k, Buffer.from(v).toString('base64')])
  )));
  return Buffer.concat([line, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function readHead(file) {
  const end = file.subarray(0, 1000).indexOf(10);
  let head = null;
  try { head = JSON.parse(file.subarray(0, end)); } catch { /* reported below */ }
  if (end < 0 || head?.format !== FORMAT) throw new Error('This is not a backup of the authenticator');
  if (head.version !== VERSION) throw new Error('This backup was made by a newer version of the authenticator: update this one first');
  return { head, length: end + 1 };
}

// { createdAt, contents }, the contents as Buffers
async function open(file, password) {
  const { head, length } = readHead(file);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', await keyOf(password, head.salt), Buffer.from(head.iv, 'hex'));
    decipher.setAAD(file.subarray(0, length));
    decipher.setAuthTag(file.subarray(-16));
    const plain = Buffer.concat([decipher.update(file.subarray(length, -16)), decipher.final()]);
    const contents = Object.fromEntries(
      Object.entries(JSON.parse(zlib.gunzipSync(plain))).map(([k, v]) => [k, Buffer.from(v, 'base64')])
    );
    return { createdAt: head.createdAt, contents };
  } catch {
    throw new Error('Wrong password, or the file is damaged');
  }
}

module.exports = { seal, open, readHead };
