'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// Asks for a password on the terminal without showing it. From a pipe, it is the first line.
const fs = require('fs');

function askPassword(question) {
  const { stdin, stderr } = process; // stderr: a backup goes to stdout
  if (!stdin.isTTY) return Promise.resolve(fs.readFileSync(0, 'utf8').split(/\r?\n/)[0]);
  stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolve, reject) => {
    let typed = '';
    const done = (finish) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stderr.write('\n');
      finish();
    };
    function onData(chunk) {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return done(() => resolve(typed));
        if (c === '\u0003' || c === '\u0004') return done(() => reject(new Error('Stopped')));
        if (c === '\u007f' || c === '\b') typed = [...typed].slice(0, -1).join('');
        else typed += c;
      }
      return undefined;
    }
    stdin.on('data', onData);
  });
}

// Twice, for a new one.
async function askNewPassword(question) {
  const password = await askPassword(question);
  if (process.stdin.isTTY && await askPassword('Once more: ') !== password) throw new Error('Not the same. Nothing changed.');
  return password;
}

module.exports = { askPassword, askNewPassword };
