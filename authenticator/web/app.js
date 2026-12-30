'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Piet Wauters
/* exported app */

async function post(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('The authenticator does not answer.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data.result;
}

function app() { // eslint-disable-line no-unused-vars
  return {
    ready: false, operator: null, hasPassword: false, busy: false,
    home: null,          // embedded in a CMS: its page to go back to
    commands: {},        // what to run on the broker's machine
    serviceError: '', message: '',
    loginName: '', loginPassword: '', loginError: '',
    passwordForm: null,

    presence: null,      // { mode, other, access }: another authenticator on the same broker, and who may write there
    reusedCodes: [],     // codes that came in again after they were used
    backup: null, crl: null, caFingerprint: '', slots: [],

    role: 'apparatus', label: '',
    ticket: null, secondsLeft: 0, paired: '', problem: '',
    certificates: [], showRevoked: false, revoking: null, revokeResult: null,

    credentials: [], showRevokedCredentials: false, credentialLabel: '', credential: null,
    revokingCredential: null, credentialRevoked: false, pool: null,

    async init() {
      this.loginName = localStorage.getItem('operator') || '';
      await this.loadSession();
      // The second use of a code may come long after the page said "Paired".
      setInterval(() => { if (this.operator && !document.hidden) this.load(['presence', 'reusedCodes']); }, 5000);
    },

    async loadSession() {
      try {
        const s = await post('session', {});
        this.operator = s.name;
        this.hasPassword = s.hasPassword;
        this.home = s.home || null;
        this.commands = s.commands;
        this.serviceError = '';
        if (s.name) await this.load();
      } catch (e) {
        this.serviceError = e.message;
      }
      this.ready = true;
    },

    async login() {
      this.busy = true;
      this.loginError = '';
      try {
        await post('login', { name: this.loginName, password: this.loginPassword });
        localStorage.setItem('operator', this.loginName);
        this.loginPassword = '';
        await this.loadSession();
      } catch (e) {
        this.loginError = e.message;
      }
      this.busy = false;
    },

    async logout() {
      await post('logout', {}).catch(() => {});
      location.reload(); // nothing of this session stays on the page
    },

    async changePassword() {
      const f = this.passwordForm;
      f.error = '';
      if (f.next !== f.again) { f.error = 'The two new passwords are not the same.'; return; }
      this.busy = true;
      try {
        await post('password', { current: f.current, next: f.next });
        this.passwordForm = null;
        this.message = 'The password has been changed.';
      } catch (e) {
        f.error = e.message;
      }
      this.busy = false;
    },

    // A function of the authenticator (api.js). Throws; an ended session shows the login.
    async call(method, ...args) {
      try {
        const result = await post(`api/${method}`, args);
        this.serviceError = '';
        return result;
      } catch (e) {
        if (e.status === 401 && this.home) location.reload(); // the CMS shows its own login
        else if (e.status === 401) {
          this.closeTicket();
          this.credential = null;
          this.operator = null;
          this.loginError = 'You have been logged out.';
        } else if (e.status === 0) this.serviceError = e.message;
        throw e;
      }
    },

    // Without names: everything.
    async load(names) {
      const SOURCES = {
        presence: 'presence', reusedCodes: 'listReusedCodes', crl: 'crlStatus', caFingerprint: 'caFingerprint', slots: 'slotStats',
        certificates: 'listCertificates', credentials: 'listCredentials', pool: 'poolStats', backup: 'backupStatus',
      };
      await Promise.all((names || Object.keys(SOURCES)).map(async (name) => {
        try { this[name] = await this.call(SOURCES[name]); } catch { /* call() has shown it; keep what is on screen */ }
      }));
    },

    // Does it, shows an error, and shows the new state.
    async act(method, ...args) {
      try { await this.call(method, ...args); } catch (e) { this.serviceError = e.message; return; }
      await this.load();
    },

    async renewCrl() {
      this.busy = true;
      await this.act('pushCrl');
      this.busy = false;
    },

    // The database's times are UTC.
    time(t) {
      return t ? new Date(`${t.replace(' ', 'T')}Z`).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '';
    },

    // The first 16 digits in groups of four, as the device shows them.
    shortFingerprint() {
      return ((this.caFingerprint || '').slice(0, 16).match(/.{4}/g) || []).join(' ');
    },

    // ── Warnings ──
    otherTitle() {
      return this.presence?.mode === 'standby'
        ? 'Pairing is switched off here: another authenticator is active.'
        : 'Two authenticators are active.';
    },

    otherText() {
      const o = this.presence?.other;
      if (!o) return '';
      const who = `${o.software || 'An unnamed one'}${o.swVersion ? ` ${o.swVersion}` : ''}, ` +
        (o.sameCa ? 'a copy of this one (same CA)' : 'with another CA');
      return this.presence.mode === 'standby'
        ? `On the same broker: ${who}. This one takes over by itself a minute after the other one is switched off. ` +
          'Only if that computer is gone and this message stays:'
        : `On the same broker: ${who}. Switch one of them off: they don't know each other's devices and revocations.`;
    },

    backupText() {
      const b = this.backup;
      if (!b?.changed) return '';
      const n = b.changed === 1 ? '1 device was' : `${b.changed} devices were`;
      return b.at
        ? `${n} paired or revoked since the last backup (${new Date(b.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}).`
        : `There is no backup yet, and ${n} paired.`;
    },

    reusedText(r) {
      const name = r.device_label ? `"${r.device_label}"` : `a new device (${r.role})`;
      if (r.reused_by === r.device_id) {
        return `The code for ${name} came in twice from ${r.device_id}. If you entered it twice on that device, ` +
          'nothing is wrong. Otherwise someone else knew the code: revoke the certificate and pair the device again with a new code.';
      }
      return `The code for ${name} was used by ${r.device_id}, and then again by ${r.reused_by}, which was refused. ` +
        'If it is your device that was refused, another one was paired in its place: revoke that one, and pair yours with a new code.';
    },

    reusedCert(r) {
      return this.certificates.find((c) => c.id === r.certificate_id) ||
        { id: r.certificate_id, role: r.role, device_id: r.device_id, device_label: r.device_label };
    },

    slotHint() {
      const s = this.slots.find((x) => x.role === this.role);
      if (!s?.installed) return `New devices can't be paired yet. Once, on the machine with the broker, run: ${this.commands.acl}`;
      if (s.free > 5) return '';
      return `Room for ${s.free} more of this kind. For more: ${this.commands.addSlots.replace('ROLE', this.role)}`;
    },

    // ── Certificates ──
    visibleCertificates() { return this.certificates.filter((c) => this.showRevoked || !c.revoked_at); },

    async issueTicket() {
      this.paired = '';
      this.problem = '';
      this.revokeResult = null;
      this.busy = true;
      try {
        await this.load(['certificates']);
        const known = new Set(this.certificates.map((c) => c.id));
        const ticket = await this.call('createTicket', this.role, this.label.trim());
        this.ticket = ticket;
        const until = performance.now() + ticket.ttlMinutes * 60000;
        this.secondsLeft = ticket.ttlMinutes * 60;
        this.follow(ticket, known, until, 0);
      } catch (e) {
        this.problem = e.message;
      }
      this.busy = false;
    },

    // Every second the time left, every other second what became of the code.
    follow(ticket, known, until, usedFor) {
      setTimeout(async () => {
        if (this.ticket?.id !== ticket.id) return;
        this.secondsLeft = Math.max(0, Math.ceil((until - performance.now()) / 1000));
        const again = (n) => this.follow(ticket, known, until, n);
        if (this.secondsLeft % 2 && this.secondsLeft > 0) return again(usedFor);

        let state;
        try { state = (await this.call('listTickets')).find((t) => t.id === ticket.id); } catch { return again(usedFor); }
        if (this.ticket?.id !== ticket.id) return;
        if (state?.disarmed_at) {
          this.problem = 'This code was cancelled: too many wrong codes were received. Issue a new one. ' +
            'If nobody mistyped a code, another device on this network may be guessing.';
          return this.closeTicket();
        }
        if (state?.redeemed_at) {
          await this.load(['certificates', 'slots', 'backup']);
          const cert = this.certificates.find((c) => !known.has(c.id) && c.role === ticket.role);
          if (!cert && usedFor < 5) return again(usedFor + 1); // it is signed just after the code is used up
          if (cert) { this.paired = cert.device_label || cert.device_id; this.label = ''; }
          else this.problem = 'The code was used, but no certificate was issued. The authenticator\'s log says why.';
          return this.closeTicket();
        }
        if (this.secondsLeft <= 0) {
          this.problem = 'The code expired without being used: no valid request arrived, whatever the device shows. ' +
            'Check that it is connected to the broker.';
          return this.closeTicket();
        }
        again(usedFor);
      }, 1000);
    },

    closeTicket() { this.ticket = null; },

    async revoke(cert) {
      this.revoking = null;
      this.revokeResult = null;
      this.paired = '';
      const name = cert.device_label || cert.device_id;
      try {
        const { brokerError } = await this.call('revokeCertificate', cert.id) || {};
        this.revokeResult = brokerError
          ? { ok: false, text: `${name} is revoked, but the broker doesn't know it yet and still accepts it: ${brokerError}. This is tried again every hour.` }
          : { ok: true, text: `${name} is revoked. If it is still connected, switch it off.` };
      } catch (e) {
        this.revokeResult = { ok: false, text: `${name} was not revoked: ${e.message}` };
      }
      await this.load();
    },

    // ── User names and passwords ──
    visibleCredentials() { return this.credentials.filter((c) => c.assigned_at && (this.showRevokedCredentials || !c.revoked_at)); },

    async assign() {
      this.busy = true;
      try {
        const cred = await this.call('assignCredential', this.credentialLabel.trim());
        if (cred) { this.credentialLabel = ''; await this.show(cred); }
        await this.load(['credentials', 'pool', 'backup']);
      } catch (e) {
        this.serviceError = e.message;
      }
      this.busy = false;
    },

    async show(c) {
      try {
        const cred = await this.call('revealCredential', c.id);
        this.credential = cred && { ...cred, link: await this.call('scoresheetLink', c.id) };
      } catch (e) {
        this.serviceError = e.message;
      }
    },

    async revokeCredential(c) {
      this.revokingCredential = null;
      this.credential = null;
      this.credentialRevoked = false;
      await this.act('revokeCredential', c.id);
      this.credentialRevoked = !this.serviceError;
    },
  };
}
