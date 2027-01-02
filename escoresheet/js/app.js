'use strict';

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function updateInstalledStatus() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
  setText('status-installed', standalone ? 'Installed (standalone)' : 'Running in browser tab');
}

function updateOnlineStatus() {
  setText('status-online', navigator.onLine ? 'Online' : 'Offline');
}

// The shell is served cache-first, so a new version only shows after a reload.
// Check for one on every open/return to the app (installed iOS apps rarely do
// this on their own) and offer the reload instead of waiting for the next launch.
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    setText('status-sw', 'Not supported by this browser');
    return;
  }
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) document.getElementById('update-banner').hidden = false;
  });
  document.getElementById('update-reload-button').addEventListener('click', () => location.reload());
  try {
    const reg = await navigator.serviceWorker.register('service-worker.js');
    setText('status-sw', reg.active ? 'Active' : 'Registered, installing…');
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      setText('status-sw', 'Updating…');
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'activated') setText('status-sw', 'Active');
        else if (worker.state === 'redundant' && !reg.active) setText('status-sw', 'Install failed — reload to retry');
      });
    });
    const checkForUpdate = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    checkForUpdate();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
  } catch (err) {
    setText('status-sw', `Registration failed: ${err.message}`);
  }
}

function defaultBrokerUrl() {
  return `wss://${location.hostname}:9002`;
}

// Accepts a full ws(s):// URL, or a bare host[:port], which gets wss:// and
// the standard OPP2 browser port 9002.
function normalizeBrokerUrl(input) {
  const v = input.trim();
  if (!v) return null;
  if (/^wss?:\/\//i.test(v)) return v;
  return /:\d+$/.test(v) ? `wss://${v}` : `wss://${v}:9002`;
}

function brokerUrl() {
  return localStorage.getItem('escoresheet.brokerUrl') || defaultBrokerUrl();
}

// A password may only go through an encrypted connection. The broker doesn't refuse one on
// its unencrypted listeners, so that has to be prevented here.
function wouldExposePassword() {
  return !!localStorage.getItem('escoresheet.mqttUsername') && !/^wss:\/\//i.test(brokerUrl());
}

function renderBrokerError() {
  const el = document.getElementById('watch-error');
  el.hidden = !wouldExposePassword();
  el.textContent = el.hidden ? '' : 'This broker address is not encrypted, so others on the network could read ' +
    'the password of this device. Use an address that starts with wss://, or leave the field empty.';
}

function initBrokerUI() {
  const input = document.getElementById('broker-input');
  input.placeholder = defaultBrokerUrl();
  input.value = localStorage.getItem('escoresheet.brokerUrl') || '';
  setText('status-broker', brokerUrl());
  input.addEventListener('change', () => {
    const url = normalizeBrokerUrl(input.value);
    if (url) localStorage.setItem('escoresheet.brokerUrl', url);
    else localStorage.removeItem('escoresheet.brokerUrl');
    input.value = url || '';
    setText('status-broker', brokerUrl());
    renderBrokerError();
    renderCaLinks();
  });
}

// ── The certificate of the server ──────────────────────────────────────────
// The authenticator announces the number of its CA certificate. When that changes, this device
// has to install the new one: a page can't see which ones are installed, only that it changed.
const AUTHENTICATOR_TOPIC = 'openpiste/_system/authenticator/connection';

// The authenticator has a page about it on the broker's machine. Without one, the server this
// app was opened from may have it.
function renderCaLinks() {
  let url = '/install-cert.html';
  if (localStorage.getItem('escoresheet.caFingerprint')) {
    try { url = `https://${new URL(brokerUrl()).hostname}:3444/certificate/`; } catch { /* not an address: keep the other one */ }
  }
  for (const a of document.querySelectorAll('.ca-link')) a.href = url;
  document.getElementById('ca-banner').hidden = !localStorage.getItem('escoresheet.newCaFingerprint');
}

function handleAuthenticator(payload) {
  const seen = payload.ca_fingerprint;
  if (payload.online !== true || typeof seen !== 'string' || !seen) return;
  const known = localStorage.getItem('escoresheet.caFingerprint');
  const host = brokerUrl();
  // Another broker is another system, not a renewal.
  if (!known || localStorage.getItem('escoresheet.caBroker') !== host) {
    localStorage.setItem('escoresheet.caFingerprint', seen);
    localStorage.setItem('escoresheet.caBroker', host);
    localStorage.removeItem('escoresheet.newCaFingerprint');
  } else if (seen === known) localStorage.removeItem('escoresheet.newCaFingerprint');
  else localStorage.setItem('escoresheet.newCaFingerprint', seen);
  renderCaLinks();
}

function initCaUI() {
  document.getElementById('ca-done-button').addEventListener('click', () => {
    localStorage.setItem('escoresheet.caFingerprint', localStorage.getItem('escoresheet.newCaFingerprint'));
    localStorage.removeItem('escoresheet.newCaFingerprint');
    renderCaLinks();
  });
  renderCaLinks();
  // An iPad says it is a Mac, but no Mac has a touch screen.
  document.getElementById('ios-trust').hidden = !(/iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
}

function renderPairedState() {
  const label = localStorage.getItem('escoresheet.deviceLabel');
  const username = localStorage.getItem('escoresheet.mqttUsername');
  const anonymous = localStorage.getItem('escoresheet.anonymous') === '1';
  const paired = !!username || anonymous;
  const shown = anonymous ? 'anonymous (testing only)' : (label || username);
  document.getElementById('pair-card').hidden = paired;
  document.getElementById('paired-card').hidden = !paired;
  setText('status-pairing', paired ? `Paired (${shown})` : 'not paired');
  if (paired) setText('paired-label', shown);
  renderBrokerError();
}

// Stores a credential directly — no network round-trip to Atlas (per
// docs/security-provisioning-discussion.md §4.5, assignment already happened on the
// operator's side; this device only needs to learn the result).
function applyPairing(username, password, label) {
  if (!username || !password) return false;
  localStorage.removeItem('escoresheet.anonymous');
  localStorage.setItem('escoresheet.mqttUsername', username);
  localStorage.setItem('escoresheet.mqttPassword', password);
  if (label) localStorage.setItem('escoresheet.deviceLabel', label);
  renderPairedState();
  return true;
}

function forgetPairing() {
  localStorage.removeItem('escoresheet.anonymous');
  localStorage.removeItem('escoresheet.deviceLabel');
  localStorage.removeItem('escoresheet.mqttUsername');
  localStorage.removeItem('escoresheet.mqttPassword');
  renderPairedState();
}

// The broker answered, but doesn't accept this name and password: trying again won't help. On an
// iPhone this happens when its keychain filled in the login of the competition software instead.
function renderRefused(err) {
  const isRefused = [4, 5, 134, 135].includes(err?.code); // MQTT 3.1.1 and 5
  document.getElementById('refused').hidden = !isRefused;
  if (!isRefused) return;
  connectionSeen();
  const username = localStorage.getItem('escoresheet.mqttUsername');
  setText('refused-text', username
    ? `The broker refuses the name "${username}" or its password. Pair again, with the name from the QR code on the pairing page.`
    : 'The broker refuses a connection without a name and password. Pair this device first.');
}

// A browser doesn't say why a connection failed: a certificate that isn't trusted looks the same
// as a broker that is off. So after a few seconds without ever connecting, name what to check.
let unreachableTimer = null;
function expectConnection() {
  clearTimeout(unreachableTimer);
  document.getElementById('unreachable').hidden = true;
  unreachableTimer = setTimeout(() => {
    const isRefused = !document.getElementById('refused').hidden;
    document.getElementById('unreachable').hidden = hasConnectedOnce || isRefused || !mqttClient;
  }, 8000);
}

function connectionSeen() {
  clearTimeout(unreachableTimer);
  document.getElementById('unreachable').hidden = true;
}

function initPairingUI() {
  // The pairing QR encodes the credential in the URL *fragment*
  // (#u=...&p=...&l=...), not the query string, so it never reaches Atlas's own
  // server (fragments are client-side only) and doesn't land in any access log.
  // Scrub it from the visible URL/history immediately after reading it.
  //
  // Deliberately pre-fill rather than auto-apply: a standalone iOS home-screen
  // install runs in a storage container isolated from Safari's own tabs, so
  // anything written straight to localStorage here never reaches the installed
  // app. A real <form> submit — an actual user gesture, not JS calling
  // localStorage directly — is what makes Safari offer to save the credential
  // to iCloud Keychain, which (unlike localStorage) *is* shared with the
  // installed app. That's why the field values only get applied from the
  // form's submit handler below, never here directly.
  let label = null;
  if (location.hash.length > 1) {
    const frag = new URLSearchParams(location.hash.slice(1));
    document.getElementById('pair-username').value = frag.get('u') || '';
    document.getElementById('pair-password').value = frag.get('p') || '';
    label = frag.get('l');
    history.replaceState(null, '', location.pathname + location.search);
  }

  document.getElementById('pair-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const errorEl = document.getElementById('pair-error');
    errorEl.hidden = true;
    const username = document.getElementById('pair-username').value.trim();
    const password = document.getElementById('pair-password').value.trim();
    if (!applyPairing(username, password, label)) {
      errorEl.textContent = 'Enter both the MQTT username and password.';
      errorEl.hidden = false;
    }
  });

  // Testing only: connects to the broker with no credentials at all, which works
  // only while its wss listener still has allow_anonymous true.
  document.getElementById('anonymous-button').addEventListener('click', () => {
    localStorage.removeItem('escoresheet.deviceLabel');
    localStorage.removeItem('escoresheet.mqttUsername');
    localStorage.removeItem('escoresheet.mqttPassword');
    localStorage.setItem('escoresheet.anonymous', '1');
    renderPairedState();
  });

  document.getElementById('forget-button').addEventListener('click', forgetPairing);
  document.getElementById('pair-again-button').addEventListener('click', () => { stopWatching(); forgetPairing(); });

  renderPairedState();
}

// ── Live piste watching (MQTT over WSS) ────────────────────────────────────
// Read-only display: subscribes to whatever the apparatus/CMS already
// publish and mirrors it. Never publishes anything — this is purely the
// "display" role from docs/roles-and-responsibilities-discussion.md §2.3.

let mqttClient = null;
let currentPiste = null;
let pubSeq = 0;

// Card-reason state — the one part of this app that publishes rather than
// just displays (docs/level2.md §18/§22). Everything else stays read-only.
let reasonDefs = null;
let currentWeapon = 'F';
let slotId = null;
let activeBoutId = null;
let officials = {};        // { referee, referee2, assessor1, assessor2 }
let annotations = [];      // flat list for the current slot
let sheetRecord = null;    // last scoresheet/record received, possibly before its slot is known
let lastScoreForCards = null;
let swappedScore = null;   // the last score with its sides exchanged, after the fencers changed sides
let deviceOnline = true;
let deviceAway = false;    // the device was offline since the last score: missing cards may be lost, not withdrawn
let lastFencers = null;    // last apparatus/fencers payload, for the active bout row
let lastClock = null;      // last apparatus/clock payload, re-applied after bout-list re-renders
let questions = [];         // cards whose reason is asked after the open dialog
let resync = null;          // after (re)connecting: which retained messages have arrived
let dialog = null;         // { side, card, step, fencerName, officialId, custom }
let hasConnectedOnce = false; // false until the first successful connect for the current piste

// Full-slot state — pool matrix, bout list, team relay banner (docs/level2.md §16/§17).
let participants = [];
let bouts = [];            // [{ id, order, left, right, result, expanded }]
let phaseType = null;
let slotLabel = '';
let matchInfo = null;

async function loadReasonDefs() {
  if (reasonDefs) return reasonDefs;
  try {
    const all = await fetch('data/reasons.json').then((r) => r.json());
    reasonDefs = all.en || null;
  } catch {
    reasonDefs = null;
  }
  return reasonDefs;
}

function cardChips(side) {
  const chips = [];
  for (let i = 0; i < (side.red_cards || 0); i++) chips.push('<span class="card-chip red"></span>');
  if (side.yellow_card) chips.push('<span class="card-chip yellow"></span>');
  if (side.black_card) chips.push('<span class="card-chip black"></span>');
  return chips.join('');
}

function renderScore(payload) {
  setText('left-score', payload.left?.score ?? 0);
  setText('right-score', payload.right?.score ?? 0);
  const leftCards = document.getElementById('left-cards');
  const rightCards = document.getElementById('right-cards');
  if (leftCards) leftCards.innerHTML = cardChips(payload.left || {});
  if (rightCards) rightCards.innerHTML = cardChips(payload.right || {});
  const priority = { L: 'Priority: left', R: 'Priority: right', N: '' }[payload.priority] || '';
  setText('priority-indicator', priority);
}

const sameSwapped = (a, b) => a?.left?.id && a?.right?.id && a.left.id === b?.right?.id && a.right.id === b?.left?.id;
const otherSide = (side) => ({ left: 'right', right: 'left' }[side] || side);

function renderFencers(payload) {
  const ids = (p) => ({ left: p?.left?.fencer, right: p?.right?.fencer });
  if (lastScoreForCards && sameSwapped(ids(lastFencers), ids(payload))) {
    swappedScore = { ...lastScoreForCards, left: lastScoreForCards.right, right: lastScoreForCards.left };
  }
  lastFencers = payload;
  const empty = !payload.left?.fencer?.id && !payload.right?.fencer?.id;
  if (!empty) {
    setText('left-name', payload.left?.fencer?.name || '—');
    setText('right-name', payload.right?.fencer?.name || '—');
  }
}

function renderClock(payload) {
  lastClock = payload;
  setText('clock-time', payload.time || '0:00');
}

// Apparatus state, from the retained apparatus/connection message — never touched
// by this e-scoresheet's own broker connectivity (see renderBrokerStatus below).
// Conflating the two used to mean "apparatus offline" could also just mean this
// phone lost WiFi, with no way to tell which from the badge alone.
function renderConnection(online) {
  const badge = document.getElementById('conn-badge');
  badge.textContent = online ? 'apparatus online' : 'apparatus offline';
  badge.className = 'badge ' + (online ? 'online' : 'offline');
}

// This e-scoresheet's own connection to the broker — independent of apparatus state.
function renderBrokerStatus(state) {
  const badge = document.getElementById('broker-badge');
  if (!badge) return;
  const label = { connecting: 'connecting…', connected: 'live', reconnecting: 'reconnecting…', disconnected: 'disconnected' }[state] || state;
  const cls = { connected: 'online', reconnecting: 'reconnecting', disconnected: 'offline' }[state] || '';
  badge.textContent = label;
  badge.className = 'badge ' + cls;
}

function renderMatch(payload) {
  currentWeapon = payload.weapon || currentWeapon;
  matchInfo = payload;
  const weaponName = { F: 'Foil', E: 'Épée', S: 'Sabre' }[payload.weapon] || payload.weapon;
  const parts = [weaponName, payload.phase_type, payload.poule, payload.match ? `Match ${payload.match}` : null]
    .filter(Boolean);
  setText('match-info', parts.join(' · '));
  renderTeamRelayBanner();
}

function renderTeamRelayBanner() {
  const el = document.getElementById('team-relay-banner');
  if (matchInfo?.type !== 'T') { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `
    <span class="relay-label">Team relay ${matchInfo.relay || ''} / ${matchInfo.relay_total || 9}</span>
    <span>${matchInfo.left_team || ''}</span>
    <span class="relay-score">${matchInfo.left_cumul ?? '—'} &ndash; ${matchInfo.right_cumul ?? '—'}</span>
    <span>${matchInfo.right_team || ''}</span>
    <span class="relay-target">target ${matchInfo.target || ''}</span>
  `;
}

function fencerNameForDialog(side) {
  const el = document.getElementById(side === 'left' ? 'left-name' : 'right-name');
  return (el && el.textContent) || (side === 'left' ? 'Left fencer' : 'Right fencer');
}

function boutFencerName(f) {
  if (!f) return 'TBD';
  return f.name || 'TBD';
}

// ── Card detection and reason recording ────────────────────────────────────

const CARDS = ['yellow', 'red', 'black'];
const cardCount = (score, side, card) => {
  const s = score?.[side] || {};
  return card === 'red' ? s.red_cards || 0 : s[`${card}_card`] ? 1 : 0;
};
const cardDifference = (a, b) => ['left', 'right'].reduce((n, side) =>
  n + CARDS.reduce((m, card) => m + Math.abs(cardCount(a, side, card) - cardCount(b, side, card)), 0), 0);

// The device publishes the fencers before the score. After a change of sides on the device the
// cards move along; after one by the CMS they may stay where they were.
function previousScore(next) {
  const swapped = swappedScore;
  swappedScore = null;
  if (!swapped || cardDifference(lastScoreForCards, next) < cardDifference(swapped, next)) return lastScoreForCards;
  questions = questions.map((q) => ({ ...q, side: otherSide(q.side) }));
  const skipped = skippedCards();
  saveSkipped({ 'left.yellow': skipped['right.yellow'], 'left.red': skipped['right.red'], 'left.black': skipped['right.black'],
    'right.yellow': skipped['left.yellow'], 'right.red': skipped['left.red'], 'right.black': skipped['left.black'] });
  if (dialog) { dialog.side = otherSide(dialog.side); dialog.fencerName = fencerNameForDialog(dialog.side); renderDialog(); }
  return swapped;
}

// The referee withdrew a card on the device: its reason goes too.
function removeWithdrawnReasons(prev, next) {
  const bout = bouts.find((b) => b.id === activeBoutId);
  if (!bout || bout.result) return;   // cleared after the bout, not withdrawn
  let removed = false;
  for (const side of ['left', 'right']) {
    for (const card of CARDS) {
      const left = cardCount(next, side, card);
      if (left >= cardCount(prev, side, card)) continue;
      const surplus = annotations
        .filter((a) => a.event === 'CARD_REASON' && a.bout_id === activeBoutId && a.side === side && a.card === card)
        .sort((a, b) => a.ts - b.ts).slice(left);   // the newest
      if (!surplus.length) continue;
      annotations = annotations.filter((a) => !surplus.includes(a));
      removed = true;
    }
  }
  if (removed) { publishAnnotationRecord(); renderBoutList(); }
}

function detectCards(prev, next) {
  for (const side of ['left', 'right']) {
    const p = prev?.[side] || {};
    const n = next?.[side] || {};
    if (!p.yellow_card && n.yellow_card) triggerDialog(side, 'yellow');
    if ((n.red_cards || 0) > (p.red_cards || 0)) triggerDialog(side, 'red');
    if (!p.black_card && n.black_card) triggerDialog(side, 'black');
  }
}

// Cards for which the referee chose "skip", kept so that reopening the app doesn't ask again.
const skippedKey = () => `${slotId}/${activeBoutId}`;
function skippedCards() {
  try {
    const stored = JSON.parse(localStorage.getItem('escoresheet.skipped'));
    return stored?.bout === skippedKey() ? stored.cards : {};
  } catch { return {}; }
}
function saveSkipped(cards) { localStorage.setItem('escoresheet.skipped', JSON.stringify({ bout: skippedKey(), cards })); }

function skipReason() {
  const cards = skippedCards();
  const key = `${dialog.side}.${dialog.card}`;
  saveSkipped({ ...cards, [key]: (cards[key] || 0) + 1 });
  closeDialog();
}

// How many cards of this kind the device shows without a reason, skipped or not yet asked.
function cardsToAsk(score, side, card) {
  const same = (x) => x && x.side === side && x.card === card;
  const reasons = annotations.filter((a) => a.event === 'CARD_REASON' && a.bout_id === activeBoutId && same(a)).length;
  const asked = questions.filter(same).length + (same(dialog) ? 1 : 0);
  return cardCount(score, side, card) - reasons - (skippedCards()[`${side}.${card}`] || 0) - asked;
}

// A withdrawn card needs no reason any more.
function dropQuestions(prev, next) {
  const skipped = skippedCards();
  for (const side of ['left', 'right']) {
    for (const card of CARDS) {
      const count = cardCount(next, side, card);
      const key = `${side}.${card}`;
      if (skipped[key] > count) saveSkipped(Object.assign(skipped, { [key]: count }));
      if (prev && count && count >= cardCount(prev, side, card)) continue;
      for (let n = -cardsToAsk(next, side, card); n > 0; n--) {
        const i = questions.findLastIndex((q) => q.side === side && q.card === card);
        if (i >= 0) questions.splice(i, 1);
        else if (dialog?.side === side && dialog.card === card) closeDialog();
      }
    }
  }
}

// Cards given while the app was closed or without a connection, for instance because the
// tablet was locked. Only once all retained messages are there: before that, a reason that
// was recorded long ago would seem to be missing.
function askMissedReasons() {
  if (!resync?.record || !resync.score || !resync.sheet) return;
  resync = null;
  dropQuestions(null, lastScoreForCards);
  for (const side of ['left', 'right']) {
    for (const card of CARDS) {
      for (let n = cardsToAsk(lastScoreForCards, side, card); n > 0; n--) triggerDialog(side, card);
    }
  }
}

function cardOfficials() {
  const list = [];
  if (officials.referee) list.push({ ...officials.referee, role: 'referee' });
  if (officials.referee2) list.push({ ...officials.referee2, role: 'referee2' });
  if (officials.assessor1) list.push({ ...officials.assessor1, role: 'assessor1' });
  if (officials.assessor2) list.push({ ...officials.assessor2, role: 'assessor2' });
  return list;
}

function roleLabel(role) {
  return { referee: 'Referee', referee2: 'Referee 2', assessor1: 'Assessor 1', assessor2: 'Assessor 2' }[role] || role;
}

function reasonsFor(card, step) {
  if (!reasonDefs) return [];
  if (step === 2) {
    return (reasonDefs.yellow || [])
      .filter((r) => !r.weapons || r.weapons.includes(currentWeapon))
      .map((r) => ({ text: r.text, drilldown: false }));
  }
  return (reasonDefs[card] || [])
    .filter((r) => !r.weapons || r.weapons.includes(currentWeapon))
    .map((r) => ({ text: r.text, drilldown: r.drilldown || false }));
}

function triggerDialog(side, card) {
  if (dialog) { questions.push({ side, card }); return; }
  const officialList = cardOfficials();
  dialog = {
    side, card, step: 1, custom: '',
    fencerName: fencerNameForDialog(side),
    officialId: officialList[0]?.id ?? null,
  };
  renderDialog();
  document.getElementById('reason-overlay').hidden = false;
}

function closeDialog() {
  dialog = null;
  document.getElementById('reason-overlay').hidden = true;
  const next = questions.shift();
  if (next) triggerDialog(next.side, next.card);
}

function dropAllQuestions() { questions = []; closeDialog(); }

function renderDialog() {
  if (!dialog) return;
  const badge = document.getElementById('dialog-card-badge');
  badge.className = 'card-badge ' + dialog.card;
  badge.textContent = dialog.card.charAt(0).toUpperCase() + dialog.card.slice(1) + ' card';
  setText('dialog-side-label', dialog.step === 2 ? 'Which Group 1 offence?' : (dialog.side === 'left' ? '← Left' : 'Right →'));
  setText('dialog-fencer-name', dialog.fencerName);
  document.getElementById('dialog-back').hidden = dialog.step !== 2;

  const officialList = cardOfficials();
  const picker = document.getElementById('official-picker');
  picker.hidden = officialList.length <= 1;
  const chips = document.getElementById('official-chips');
  chips.innerHTML = '';
  for (const o of officialList) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'official-chip' + (dialog.officialId === o.id ? ' selected' : '');
    chip.textContent = `${o.name} (${roleLabel(o.role)})`;
    chip.addEventListener('click', () => { dialog.officialId = o.id; renderDialog(); });
    chips.appendChild(chip);
  }

  const grid = document.getElementById('reason-grid');
  grid.innerHTML = '';
  for (const r of reasonsFor(dialog.card, dialog.step)) {
    const btn = document.createElement('button');
    btn.className = 'reason-btn' + (r.drilldown ? ' drilldown' : '');
    btn.textContent = r.drilldown ? r.text + ' ▸' : r.text;
    btn.addEventListener('click', () => {
      if (r.drilldown) { dialog.step = 2; renderDialog(); }
      else submitReason(r.text);
    });
    grid.appendChild(btn);
  }

  document.getElementById('reason-custom').value = dialog.custom;
}

function selectedOfficial() {
  const o = cardOfficials().find((o) => o.id === dialog.officialId);
  return o ? { id: o.id, name: o.name, role: o.role } : null;
}

function submitReason(reasonText) {
  if (!reasonText?.trim() || !dialog) return;
  const { side, card, step } = dialog;
  const prefix = reasonDefs?.strings?.repeated_group1_prefix ?? 'Repeated Group 1: ';
  const reason = step === 2 ? prefix + reasonText.trim() : reasonText.trim();
  const official = selectedOfficial();

  publishCardReason(side, card, reason, official);
  annotations = [{ bout_id: activeBoutId || null, event: 'CARD_REASON', side, card, reason, ts: Date.now(), official }, ...annotations];
  publishAnnotationRecord();
  renderBoutList();
  closeDialog();
}

function annotationsHtml(boutId) {
  const list = annotations.filter((a) => a.bout_id === boutId);
  if (!list.length) return '';
  return `<div class="annotations">${list.map((a) => `
    <div class="annotation-row">
      <span class="card-chip ${a.card}"></span>
      <span class="annotation-side">${a.side}</span>
      <span class="annotation-reason">${a.reason}${a.official ? ` — ${a.official.name}` : ''}</span>
      <span class="annotation-time">${new Date(a.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
    </div>
  `).join('')}</div>`;
}

function publishCardReason(side, card, reason, official) {
  if (!mqttClient || !currentPiste) return;
  const payload = {
    protocol: 'OPP2', version: '1.0', seq: ++pubSeq, ts: Date.now(),
    event: 'CARD_REASON', bout_id: activeBoutId || undefined, side, card, reason,
    ...(official ? { official } : {}),
  };
  mqttClient.publish(`openpiste/${currentPiste}/scoresheet/event`, JSON.stringify(payload), { qos: 1 });
}

// docs/level2.md §17/§24 — slot-level navigation, distinct from the apparatus's
// own bout-level NEXT/PREV. The CMS silently ignores these when the guard
// conditions aren't met (current slot still has unconfirmed bouts, or already
// has confirmed results) — no error surfaces here, the retained software/record
// simply won't change if the request was rejected.
function publishSlotControl(command) {
  if (!mqttClient || !currentPiste) return;
  const payload = { protocol: 'OPP2', version: '1.0', seq: ++pubSeq, ts: Date.now(), command };
  mqttClient.publish(`openpiste/${currentPiste}/scoresheet/control`, JSON.stringify(payload), { qos: 1 });
}

function publishAnnotationRecord() {
  if (!mqttClient || !currentPiste || !slotId) return;
  const payload = {
    protocol: 'OPP2', version: '1.0', seq: ++pubSeq, slot_id: slotId,
    annotations: annotations.map((a) => ({
      bout_id: a.bout_id, event: a.event, side: a.side, card: a.card, reason: a.reason, ts: a.ts,
      ...(a.official ? { official: a.official } : {}),
    })),
  };
  mqttClient.publish(`openpiste/${currentPiste}/scoresheet/record`, JSON.stringify(payload), { qos: 1, retain: true });
}

// docs/level2.md §18 "Fencer swap mid-bout": a reason stays with its fencer.
function swapReasons(boutId) {
  if (!annotations.some((a) => a.bout_id === boutId)) return;
  annotations = annotations.map((a) => (a.bout_id === boutId ? { ...a, side: otherSide(a.side) } : a));
  publishAnnotationRecord();
}

// ── Slot/record tracking (docs/level2.md §17/§18) ──────────────────────────

function handleSoftwareRecord(payload) {
  const newSlotId = payload.slot_id;
  if (!newSlotId) return;
  const prevActive = activeBoutId;
  const slotChanged = newSlotId !== slotId;
  const firstRecord = slotId === null;

  officials = {
    referee: payload.referee || null,
    referee2: payload.referee2 || null,
    assessor1: payload.assessor1 || null,
    assessor2: payload.assessor2 || null,
  };

  if (slotChanged) {
    slotId = newSlotId;
    phaseType = payload.phase_type || null;
    slotLabel = payload.label || '';
    participants = payload.participants || [];
    activeBoutId = payload.active_bout || null;
    bouts = (payload.bouts || []).map((b, i) => ({
      id: b.id, order: b.order || i + 1, left: b.left || null, right: b.right || null,
      result: b.result || null, expanded: b.id === activeBoutId,
    }));
    // The first record after opening the app is no new slot: what the broker already
    // sent about the current bout stays.
    if (!firstRecord) { dropAllQuestions(); lastScoreForCards = null; swappedScore = null; lastFencers = null; lastClock = null; }
    restoreAnnotations();
  } else {
    activeBoutId = payload.active_bout || null;
    slotLabel = payload.label || slotLabel;
    if (payload.participants?.length) participants = payload.participants;
    for (const b of bouts) {
      const pb = (payload.bouts || []).find((x) => x.id === b.id);
      if (!pb) continue;
      if (sameSwapped(b, pb)) swapReasons(b.id);
      if (pb.left) b.left = pb.left;
      if (pb.right) b.right = pb.right;
      b.result = pb.result || null;
      if (b.id === activeBoutId && !b.expanded) b.expanded = true;
      if (b.id !== activeBoutId && b.expanded && activeBoutId !== prevActive) b.expanded = false;
    }
    if (activeBoutId !== prevActive) { dropAllQuestions(); lastScoreForCards = null; swappedScore = null; lastFencers = null; lastClock = null; }
  }

  renderSlotInfo();
  renderMatrix();
  renderBoutList();
}

function renderSlotInfo() {
  const names = [officials.referee, officials.referee2, officials.assessor1, officials.assessor2]
    .filter(Boolean).map((o) => o.name);
  const parts = [slotLabel, names.length ? `Officials: ${names.join(', ')}` : null].filter(Boolean);
  setText('slot-info', parts.join(' · '));
}

// docs/level2.md §18: take over the reasons already recorded for this slot. An empty list is
// only published when there are none; at once, it would erase them at the broker.
function restoreAnnotations() {
  annotations = sheetRecord?.slot_id === slotId ? sheetRecord.annotations || [] : [];
  const slot = slotId;
  const piste = currentPiste;
  setTimeout(() => {
    if (piste === currentPiste && slot === slotId && sheetRecord?.slot_id !== slot) publishAnnotationRecord();
  }, 2000);
}

function handleScoresheetRecord(payload) {
  sheetRecord = payload;
  if (!payload.slot_id || payload.slot_id !== slotId) return;
  annotations = payload.annotations || [];
  renderBoutList();
}

// ── Pool matrix (docs/level2.md §17 participants; same ranking algorithm as
// public/scoresheet.html's matrix getter) ──────────────────────────────────

function computeMatrix() {
  if (phaseType !== 'pool' || !participants.length) return null;
  const n = participants.length;
  const idxOf = {};
  participants.forEach((p, i) => { idxOf[p.id] = i; });
  const grid = Array.from({ length: n }, () => Array(n).fill(null));
  const stats = Array.from({ length: n }, () => ({ v: 0, ts: 0, tr: 0, m: 0 }));
  for (const bout of bouts) {
    if (!bout.result || !bout.left || !bout.right) continue;
    const li = idxOf[bout.left.id];
    const ri = idxOf[bout.right.id];
    if (li === undefined || ri === undefined) continue;
    const { left_score: ls, right_score: rs } = bout.result;
    const lWon = ls > rs;
    grid[li][ri] = { score: ls, won: lWon };
    grid[ri][li] = { score: rs, won: !lWon };
    stats[li].ts += ls; stats[li].tr += rs; stats[li].m++; if (lWon) stats[li].v++;
    stats[ri].ts += rs; stats[ri].tr += ls; stats[ri].m++; if (!lWon) stats[ri].v++;
  }
  const order = [...Array(n).keys()];
  order.sort((a, b) => {
    if (!stats[a].m) return 1;
    if (!stats[b].m) return -1;
    const vmA = stats[a].v / stats[a].m, vmB = stats[b].v / stats[b].m;
    if (vmA !== vmB) return vmB - vmA;
    const iA = stats[a].ts - stats[a].tr, iB = stats[b].ts - stats[b].tr;
    if (iA !== iB) return iB - iA;
    return stats[b].ts - stats[a].ts;
  });
  const rankOf = {};
  order.forEach((idx, pos) => { rankOf[idx] = pos + 1; });
  return { participants, grid, stats, rankOf };
}

function renderMatrix() {
  const section = document.getElementById('matrix-section');
  const matrix = computeMatrix();
  if (!matrix) { section.hidden = true; return; }
  section.hidden = false;

  const wrap = document.getElementById('matrix-wrap');
  const { participants: ps, grid, stats, rankOf } = matrix;
  let html = '<table class="mtx"><thead><tr><th>#</th><th class="td-name">Name</th>';
  ps.forEach((_, j) => { html += `<th>${j + 1}</th>`; });
  html += '<th>V/M</th><th>Ind</th><th>TS</th><th>TR</th><th class="td-rank">Rank</th></tr></thead><tbody>';
  ps.forEach((p, i) => {
    html += `<tr><td>${i + 1}</td><td class="td-name">${boutFencerName(p)}</td>`;
    ps.forEach((_, j) => {
      if (i === j) { html += '<td class="td-diag"></td>'; return; }
      const d = grid[i][j];
      if (!d) { html += '<td class="td-empty"></td>'; return; }
      html += `<td class="${d.won ? 'td-won' : 'td-lost'}">${d.won ? 'V' + d.score : d.score}</td>`;
    });
    const s = stats[i];
    const vm = s.m > 0 ? (s.v / s.m).toFixed(2) : '—';
    const ind = s.ts - s.tr;
    html += `<td>${vm}</td><td>${ind > 0 ? '+' + ind : ind}</td><td>${s.m ? s.ts : ''}</td><td>${s.m ? s.tr : ''}</td>`;
    html += `<td class="td-rank">${s.m ? (rankOf[i] ?? '—') : '—'}</td></tr>`;
  });
  html += '</tbody></table>';
  wrap.innerHTML = html;
}

// ── Bout list ────────────────────────────────────────────────────────────

function boutHeaderScore(bout) {
  if (bout.result) return `${bout.result.left_score} : ${bout.result.right_score}`;
  if (bout.id === activeBoutId && lastScoreForCards) return `${lastScoreForCards.left?.score ?? '—'} : ${lastScoreForCards.right?.score ?? '—'}`;
  return '— : —';
}

function liveScoreboardHtml() {
  const s = lastScoreForCards;
  const leftName = lastFencers?.left?.fencer?.id ? lastFencers.left.fencer.name : null;
  const rightName = lastFencers?.right?.fencer?.id ? lastFencers.right.fencer.name : null;
  return `
    <div class="scoreboard">
      <div class="fencer">
        <div class="fencer-name" id="left-name">${leftName || '—'}</div>
        <div class="fencer-score" id="left-score">${s?.left?.score ?? 0}</div>
        <div class="fencer-cards" id="left-cards">${cardChips(s?.left || {})}</div>
      </div>
      <div class="clock-box">
        <div class="clock" id="clock-time">${lastClock?.time || '0:00'}</div>
        <div class="priority" id="priority-indicator"></div>
      </div>
      <div class="fencer">
        <div class="fencer-name" id="right-name">${rightName || '—'}</div>
        <div class="fencer-score" id="right-score">${s?.right?.score ?? 0}</div>
        <div class="fencer-cards" id="right-cards">${cardChips(s?.right || {})}</div>
      </div>
    </div>
  `;
}

function renderBoutList() {
  const listEl = document.getElementById('bout-list');
  const emptyMsg = document.getElementById('no-bouts-msg');
  if (!bouts.length) {
    listEl.innerHTML = '';
    emptyMsg.hidden = false;
    return;
  }
  emptyMsg.hidden = true;

  listEl.innerHTML = bouts.map((bout) => {
    const isLive = bout.id === activeBoutId && !bout.result;
    const header = `
      <div class="bout-header ${bout.result ? 'bout-finished' : ''}" data-bout-id="${bout.id}">
        <span class="bout-order">${bout.order || ''}</span>
        <span class="bout-fname">${boutFencerName(bout.left)}</span>
        <span class="bout-inline-score ${isLive ? 'live' : ''} ${bout.result ? 'finished' : ''}">${boutHeaderScore(bout)}</span>
        <span class="bout-fname right">${boutFencerName(bout.right)}</span>
        ${isLive ? '<span class="live-badge">LIVE</span>' : ''}
        <span class="toggle-arrow ${bout.expanded ? 'open' : ''}">&#9656;</span>
      </div>
    `;
    const body = bout.expanded ? `
      <div class="bout-body">
        ${isLive ? liveScoreboardHtml() : ''}
        ${annotationsHtml(bout.id)}
      </div>
    ` : '';
    return `<div class="bout-item ${isLive ? 'live-item' : ''}">${header}${body}</div>`;
  }).join('');

  // Re-apply the live topic values now that the DOM nodes exist again.
  if (lastScoreForCards) renderScore(lastScoreForCards);
}

function toggleBout(id) {
  const b = bouts.find((b) => b.id === id);
  if (b) { b.expanded = !b.expanded; renderBoutList(); }
}

function watchPiste(piste) {
  if (wouldExposePassword()) { renderBrokerError(); return; }
  if (mqttClient) { mqttClient.end(true); mqttClient = null; }

  currentPiste = piste;
  localStorage.setItem('escoresheet.piste', piste);
  document.getElementById('watch-error').hidden = true;
  document.getElementById('paired-card').hidden = true;
  document.getElementById('live-card').hidden = false;
  setText('live-piste-label', piste);
  renderConnection(false);
  renderBrokerStatus('connecting');
  renderRefused(null);
  hasConnectedOnce = false;
  expectConnection();

  slotId = null; activeBoutId = null; officials = {}; annotations = []; sheetRecord = null;
  dropAllQuestions();
  lastScoreForCards = null; swappedScore = null; lastFencers = null; lastClock = null;
  participants = []; bouts = []; phaseType = null; slotLabel = ''; matchInfo = null;
  renderSlotInfo();
  renderMatrix();
  renderBoutList();
  document.getElementById('team-relay-banner').hidden = true;
  setText('match-info', '');
  loadReasonDefs();

  const url = brokerUrl();
  const topicPrefix = `openpiste/${piste}`;
  const mqttUsername = localStorage.getItem('escoresheet.mqttUsername');
  const mqttPassword = localStorage.getItem('escoresheet.mqttPassword');
  mqttClient = mqtt.connect(url, {
    reconnectPeriod: 2000,
    ...(mqttUsername ? { username: mqttUsername, password: mqttPassword } : {}),
  });

  mqttClient.on('connect', () => {
    if (hasConnectedOnce) {
      // Reconnecting after a drop, not the first connect for this piste. The
      // retained snapshot we're about to receive again reflects only the
      // *current* state — if more than one card/touch happened while we were
      // disconnected, diffing it against what we last saw before the drop could
      // misattribute or undercount what actually happened (e.g. two red cards
      // collapsed into one). Resync silently instead of risking a false or
      // incomplete card-reason trigger; askMissedReasons then looks at what is shown.
      lastScoreForCards = null;
      swappedScore = null;
      lastFencers = null;
      lastClock = null;
    }
    hasConnectedOnce = true;
    resync = { record: false, score: false, sheet: false };
    renderBrokerStatus('connected');
    connectionSeen();
    renderRefused(null);
    // The records first: they say which bout the rest belongs to.
    mqttClient.subscribe(`${topicPrefix}/software/record`);
    mqttClient.subscribe(`${topicPrefix}/scoresheet/record`);
    mqttClient.subscribe(`${topicPrefix}/apparatus/connection`);
    mqttClient.subscribe(`${topicPrefix}/apparatus/fencers`);
    mqttClient.subscribe(`${topicPrefix}/apparatus/score`);
    mqttClient.subscribe(`${topicPrefix}/apparatus/clock`);
    mqttClient.subscribe(`${topicPrefix}/software/match`);
    mqttClient.subscribe(AUTHENTICATOR_TOPIC);
  });

  mqttClient.on('message', (topic, message) => {
    let payload;
    try { payload = JSON.parse(message.toString()); } catch { return; }
    if (topic === AUTHENTICATOR_TOPIC) { handleAuthenticator(payload); return; }
    const type = topic.slice(topicPrefix.length + 1);
    if (type === 'apparatus/connection') {
      deviceOnline = !!payload.online;
      if (!deviceOnline) deviceAway = true;
      renderConnection(!!payload.online);
    }
    else if (type === 'apparatus/fencers') renderFencers(payload);
    else if (type === 'apparatus/score') {
      const previous = lastScoreForCards && previousScore(payload);
      lastScoreForCards = payload;
      if (previous) {
        detectCards(previous, payload);
        if (!deviceAway) removeWithdrawnReasons(previous, payload);
      }
      if (deviceOnline) deviceAway = false;
      renderScore(payload);
      if (previous) dropQuestions(previous, payload);
      if (resync) resync.score = true;
    }
    else if (type === 'apparatus/clock') renderClock(payload);
    else if (type === 'software/match') renderMatch(payload);
    else if (type === 'software/record') {
      handleSoftwareRecord(payload);
      if (resync) resync.record = true;
    }
    else if (type === 'scoresheet/record') {
      handleScoresheetRecord(payload);
      if (resync && payload.slot_id === slotId) resync.sheet = true;
    }
    askMissedReasons();
  });

  mqttClient.on('reconnect', () => renderBrokerStatus('reconnecting'));
  mqttClient.on('close', () => renderBrokerStatus('disconnected'));
  mqttClient.on('offline', () => renderBrokerStatus('disconnected'));
  // 'error' precedes 'close' in practice — avoid a duplicate/flickery state change.
  mqttClient.on('error', (err) => {
    console.error('[escoresheet] MQTT error:', err.message);
    renderRefused(err);
  });
}

// A locked tablet loses its connection, sometimes without the browser noticing for a minute.
let hiddenSince = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenSince = Date.now(); return; }
  const away = hiddenSince !== null && Date.now() - hiddenSince > 5000;
  hiddenSince = null;
  if (!away || !mqttClient) return;
  // Not a new client: a reason that wasn't sent yet has to be sent after reconnecting.
  if (mqttClient.connected) mqttClient.stream.destroy();
  else mqttClient.reconnect();
});

function stopWatching() {
  if (mqttClient) { mqttClient.end(true); mqttClient = null; }
  currentPiste = null;
  document.getElementById('live-card').hidden = true;
  document.getElementById('paired-card').hidden = false;
}

function initReasonDialogUI() {
  document.getElementById('dialog-back').addEventListener('click', () => { dialog.step = 1; renderDialog(); });
  document.getElementById('reason-skip').addEventListener('click', skipReason);
  document.getElementById('reason-custom').addEventListener('input', (e) => { if (dialog) dialog.custom = e.target.value; });
  document.getElementById('reason-custom').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && dialog?.custom.trim()) submitReason(dialog.custom.trim());
  });
  document.getElementById('reason-submit').addEventListener('click', () => {
    if (dialog?.custom.trim()) submitReason(dialog.custom.trim());
  });
}

function initLiveUI() {
  const lastPiste = localStorage.getItem('escoresheet.piste');
  if (lastPiste) document.getElementById('piste-input').value = lastPiste;

  document.getElementById('watch-button').addEventListener('click', () => {
    const piste = document.getElementById('piste-input').value.trim();
    const errorEl = document.getElementById('watch-error');
    if (!piste) {
      errorEl.textContent = 'Enter a piste id first.';
      errorEl.hidden = false;
      return;
    }
    watchPiste(piste);
  });

  document.getElementById('change-piste-button').addEventListener('click', stopWatching);

  document.getElementById('next-slot-button').addEventListener('click', () => publishSlotControl('NEXT_SLOT'));
  document.getElementById('prev-slot-button').addEventListener('click', () => publishSlotControl('PREV_SLOT'));

  document.getElementById('bout-list').addEventListener('click', (e) => {
    const header = e.target.closest('.bout-header');
    if (header) toggleBout(Number(header.dataset.boutId));
  });

  document.getElementById('matrix-toggle').addEventListener('click', () => {
    const wrap = document.getElementById('matrix-wrap');
    const arrow = document.getElementById('matrix-arrow');
    wrap.hidden = !wrap.hidden;
    arrow.classList.toggle('open', !wrap.hidden);
  });
}

function initTheme() {
  const saved = localStorage.getItem('escoresheet.theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);

  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme')
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('escoresheet.theme', next);
  });
}

window.addEventListener('online', updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);

initTheme();
updateInstalledStatus();
updateOnlineStatus();
registerServiceWorker();
initPairingUI();
initCaUI();
initBrokerUI();
initLiveUI();
initReasonDialogUI();
