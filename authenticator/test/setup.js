'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
// A deployment in a temporary folder: a CA, a real Mosquitto with the real access rules, and
// one or more authenticators as services, each on its own free ports. Needs mosquitto,
// mosquitto_passwd and openssl, but no root, and touches nothing outside that folder.
require('reflect-metadata');
const cp     = require('child_process');
const crypto = require('crypto');
const fs     = require('fs');
const https  = require('https');
const mqtt   = require('mqtt');
const net    = require('net');
const os     = require('os');
const path   = require('path');
const x509   = require('@peculiar/x509');

x509.cryptoProvider.set(crypto.webcrypto);

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'correct horse battery';
const REQUEST = 'openpiste/_system/provision/request';
const RESPONSES = 'openpiste/_system/authenticator/response/#';
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(what, check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Waited too long: ${what}`);
    await sleep(100);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const exited = (p) => new Promise((resolve) => { if (p.exitCode !== null || p.signalCode) resolve(); else p.once('exit', resolve); });

function deployment(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authenticator-test-'));
  const at = (...p) => path.join(dir, ...p);
  const processes = new Set();
  const d = { dir, at };

  t.after(async () => {
    for (const p of processes) p.kill('SIGKILL');
    await Promise.all([...processes].map(exited));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const envOf = (data) => ({
    ...process.env,
    PATH: `${path.join(__dirname, 'bin')}:${process.env.PATH}`,
    AUTHENTICATOR_DATA_DIR: data,
    AUTHENTICATOR_BROKER_URL: `mqtts://localhost:${d.port}`,
    AUTHENTICATOR_PLAIN_BROKER_URL: `mqtts://localhost:${d.wsPort}`, // the test broker has no plain listener
    AUTHENTICATOR_DEPLOYED_CRL: at('broker.crl'),
    AUTHENTICATOR_PUSH_CRL_SCRIPT: path.join(__dirname, 'bin', 'push-crl.sh'),
    TEST_BROKER_PID: at('broker.pid'),
  });

  // The command line, on the data in this folder: { status, stdout, stderr }
  d.cli = (data, args, input = '') => cp.spawnSync(process.execPath, [path.join(ROOT, 'cli.js'), ...args], { env: envOf(data), input, encoding: 'utf8' });

  d.mustCli = (data, args, input) => {
    const r = d.cli(data, args, input);
    if (r.status !== 0) throw new Error(`cli.js ${args.join(' ')}: ${r.stderr}`);
    return r;
  };

  // The access rules and the user names, as `openpiste-authenticator acl` does it.
  d.pushAcl = (data) => {
    d.mustCli(data, ['broker-files', dir]);
    d.mustCli(data, ['broker-files-installed', dir]);
    if (d.broker) d.broker.kill('SIGHUP');
  };

  // A data folder with a CA, credentials and a password, and the broker's files.
  d.create = async (name = 'data') => {
    const data = at(name);
    fs.mkdirSync(path.join(data, 'tls'), { recursive: true });
    d.port = await freePort();
    d.wsPort = await freePort();
    cp.execFileSync('bash', [path.join(ROOT, 'scripts', 'generate-tls-cert.sh')], {
      env: { ...process.env, TLS_DIR: at('server'), CA_DIR: path.join(data, 'tls') }, stdio: 'pipe',
    });
    d.ca = fs.readFileSync(path.join(data, 'tls', 'ca.crt'));
    d.mustCli(data, ['add-credentials', '2']);
    d.mustCli(data, ['set-password'], `${PASSWORD}\n`);
    d.mustCli(data, ['refresh-crl']);
    fs.copyFileSync(path.join(data, 'tls', 'ca.crl'), at('broker.crl'));
    d.pushAcl(data);
    const tls = `cafile ${path.join(data, 'tls', 'ca.crt')}\ncertfile ${at('server', 'server.crt')}\nkeyfile ${at('server', 'server.key')}\n`;
    fs.writeFileSync(at('mosquitto.conf'), `pid_file ${at('broker.pid')}\nallow_anonymous true\npersistence false
password_file ${at('passwd')}\nacl_file ${at('acl.conf')}
listener ${d.port} 127.0.0.1\n${tls}require_certificate true\nuse_identity_as_username true\ncrlfile ${at('broker.crl')}
listener ${d.wsPort} 127.0.0.1\n${tls}`);
    return data;
  };

  d.startBroker = async () => {
    d.broker = cp.spawn('mosquitto', ['-c', at('mosquitto.conf')], { stdio: 'ignore' });
    processes.add(d.broker);
    await until('the broker starts', () => fs.existsSync(at('broker.pid')) && new Promise((resolve) => {
      const s = net.connect(d.port, '127.0.0.1', () => { s.destroy(); resolve(true); }).on('error', () => resolve(false));
    }));
  };

  // Another authenticator with the same contents, as after copying a disk.
  d.copy = (data, name) => { fs.cpSync(data, at(name), { recursive: true }); return at(name); };

  d.start = async (data) => {
    const webPort = await freePort();
    const socket = `${data}.sock`;
    const p = cp.spawn(process.execPath, ['-r', path.join(__dirname, 'shortTimes.js'), path.join(ROOT, 'server.js')], {
      env: { ...envOf(data), AUTHENTICATOR_SOCKET: socket, AUTHENTICATOR_WEB_PORT: String(webPort) },
    });
    processes.add(p);
    let log = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (x) => { log += x; });
    let cookie;

    const service = {
      data,
      webPort,
      get log() { return log; },
      cms: require('../client').connect(socket),
      // One request to its page: { status, headers, text, json }
      request: (url, body, { method = 'POST', headers = {}, raw } = {}) => new Promise((resolve, reject) => {
        const req = https.request({
          host: 'localhost', port: webPort, path: url, method, ca: d.ca,
          headers: { ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), ...headers },
        }, (res) => {
          let text = '';
          res.on('data', (x) => { text += x; });
          res.on('end', () => {
            let json;
            try { json = JSON.parse(text); } catch { /* a page */ }
            resolve({ status: res.statusCode, headers: res.headers, text, json });
          });
        });
        req.on('error', reject);
        req.end(raw ?? (method === 'POST' ? JSON.stringify(body) : undefined));
      }),
      // cookie: undefined when refused
      login: async (password = PASSWORD, name = 'Operator') => {
        const r = await service.request('/login', { password, name });
        return { ...r, cookie: r.headers['set-cookie']?.[0].split(';')[0] };
      },
      // What the operator does on the page
      page: async (method, ...args) => {
        cookie ??= (await service.login()).cookie;
        const r = await service.request(`/api/${method}`, args, { headers: { cookie } });
        if (r.status !== 200) throw new Error(r.json?.error ?? `${method}: ${r.status}`);
        return r.json.result;
      },
      presence: () => service.cms.presence().catch(() => ({})),
      stop: async (signal = 'SIGTERM') => { p.kill(signal); await exited(p); processes.delete(p); },
    };
    await until(`the authenticator starts: ${log}`, async () => (await service.presence()).mode !== undefined && /web page on port/.test(log));
    return service;
  };

  d.startActive = async (data) => {
    const service = await d.start(data);
    await until('it is active', async () => (await service.presence()).mode === 'active' && /connected to/.test(service.log));
    return service;
  };

  // Resolves to the connection, or rejects with the reason. Without a certificate: over the
  // listener for user names, where anonymous is allowed too.
  d.connect = (options = {}) => new Promise((resolve, reject) => {
    const port = options.cert ? d.port : d.wsPort;
    const client = mqtt.connect(`mqtts://localhost:${port}`, { ca: d.ca, reconnectPeriod: 0, connectTimeout: 3000, ...options });
    t.after(() => client.end(true));
    client.once('connect', () => { client.on('error', () => {}); resolve(client); });
    client.once('error', reject);
    client.once('close', () => reject(new Error('closed')));
  });

  d.newRequest = async (fields) => {
    const keys = await crypto.webcrypto.subtle.generateKey(EC, true, ['sign', 'verify']);
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: 'CN=ignored', keys, signingAlgorithm: EC });
    return {
      key: crypto.KeyObject.from(keys.privateKey).export({ type: 'pkcs8', format: 'pem' }),
      message: { protocol: 'OPP2', version: '1.0', seq: 1, ts: Date.now(), role: 'apparatus', device_id: 'box', csr: csr.toString('pem'), ...fields },
    };
  };

  // As a new device: anonymous. Resolves to the answer, or null when none comes.
  d.send = async (message, ms = 5000) => {
    const client = await d.connect();
    try {
      let answer = null;
      client.on('message', (topic, m) => { if (topic.endsWith(`/${message.device_id}`)) answer = JSON.parse(m); });
      await client.subscribeAsync(RESPONSES);
      await client.publishAsync(REQUEST, JSON.stringify(message), { qos: 1 });
      await until('an answer', () => answer, ms).catch(() => {});
      return answer;
    } finally { client.end(true); }
  };

  // Pairs a device with a new code: { key, cert, answer, code, message }
  d.pair = async (service, fields = {}) => {
    const { code } = await service.page('createTicket', fields.role ?? 'apparatus', 'A box');
    const { key, message } = await d.newRequest({ code, ...fields });
    const answer = await d.send(message);
    return { key, cert: answer?.cert, answer, code, message };
  };

  return d;
}

module.exports = { deployment, until, sleep, PASSWORD, ROOT };
