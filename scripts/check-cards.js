'use strict';
// Checks the list of cards (services/cards.js, lib/pisteCards.js): which messages of a scoring
// device add or withdraw a card, together with changes by an operator and reasons from the
// e-scoresheet. Own database in memory. Usage: node scripts/check-cards.js
const Database = require('better-sqlite3');
const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const db   = new Database(':memory:');
const dir  = path.join(ROOT, 'db/migrations');
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (f.startsWith('051')) {
    db.exec("INSERT INTO card_reasons (piste_id, side, card, reason) VALUES ('1','left','red','old one')");
  }
  db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
}
const dbFile = require.resolve('../db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const Card       = require('../services/cards');
const Bout       = require('../services/bouts');
const PisteCards = require('../lib/pisteCards');

let checks = 0, fails = 0;
const run = (sql, ...p) => db.prepare(sql).run(...p).lastInsertRowid;
const is  = (what, got, want) => {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL: ${what}: ${JSON.stringify(got)}, should be ${JSON.stringify(want)}`); }
};
const refused = (what, fn) => { checks++; try { fn(); fails++; console.log(`FAIL: ${what} is accepted`); } catch (e) { if (!e.status) { fails++; console.log(`FAIL: ${what}: ${e.message}`); } } };

const tid   = run("INSERT INTO tournaments (name) VALUES ('T')");
const comp  = run("INSERT INTO competitions (tournament_id, name, weapon, gender) VALUES (?, 'C', 'foil', 'M')", tid);
const phase = run("INSERT INTO phases (competition_id, phase_order, type, rule_doc) VALUES (?, 1, 'de', 'de-standard.json')", comp);
const [a, b] = ['A', 'B'].map((n) => run('INSERT INTO competitors (competition_id, first_name, last_name) VALUES (?,?,?)', comp, n, n));
const newBout = () => run('INSERT INTO bouts (phase_id, left_id, right_id) VALUES (?,?,?)', phase, a, b);
// 'Y' yellow, 'R' red, 'B' black, per side; the touches before it.
const score = (l, r) => Object.fromEntries([['left', l], ['right', r]].map(([side, t]) => [side, {
  score: parseInt(t, 10) || 0, yellow_card: t.includes('Y'), red_cards: (t.match(/R/g) || []).length, black_card: t.includes('B') }]));
const list = (id) => ['left', 'right'].map((s) => Card.findByBout(id).filter((c) => c.side === s).map((c) => c.card[0].toUpperCase()).sort().join('')).join('|');

// A piste with a bout on it, and a way to send what its device shows.
function piste() {
  const p = { t: PisteCards.start(), bout: null };
  p.next   = (id = newBout()) => { p.bout = id; PisteCards.newBout(p.t, id); return p; };
  p.show   = (l, r = '0') => { p.changed = PisteCards.score(p.t, p.bout, '1', score(l, r)); return list(p.bout); };
  p.away   = () => { PisteCards.deviceReturned(p.t); return p; };
  p.reason = (side, card, reason) => Card.recordReason({ boutId: p.bout, pisteId: '1', side, card, reason });
  p.reasons = () => Card.findByBout(p.bout).map((c) => c.reason);
  return p;
}
let p;

is('old reasons are kept', db.prepare("SELECT card, reason, source FROM cards").all(), [{ card: 'red', reason: 'old one', source: 'scoresheet' }]);

p = piste().next();
is('a yellow card', p.show('0Y'), 'Y|');
is('the same message again', [p.show('0Y'), p.changed], ['Y|', false]);
is('two red cards for the other', p.show('2Y', '1RR'), 'Y|RR');
is('one red card withdrawn', p.show('1Y', '1R'), 'Y|R');
is('the withdrawn card is kept, marked', db.prepare('SELECT COUNT(*) n FROM cards WHERE bout_id=? AND withdrawn_at IS NOT NULL').get(p.bout).n, 1);
is('the log', db.prepare('SELECT event_type t FROM events WHERE bout_id=? ORDER BY id').all(p.bout).map((e) => e.t),
  ['card.yellow', 'card.red', 'card.red', 'card.withdrawn']);

p = piste().next(); p.show('0', '1R'); p.reason('right', 'red', 'x'); p.show('0', '2RR'); p.reason('right', 'red', 'y');
is('each red card gets its own reason', p.reasons(), ['x', 'y']);
p = piste().next(); p.reason('left', 'red', 'x');
is('the reason comes before the card', [p.show('0R'), p.reasons()], ['R|', ['x']]);
p = piste().next(); p.show('0Y'); p.reason('left', 'yellow', 'x'); p.reason('left', 'yellow', 'y');
is('a corrected reason of a yellow card', p.reasons(), ['y']);

p = piste().next(); p.show('5Y', '3RY'); p.next();
is('new bout: the display still has the old cards', p.show('5Y', '3RY'), '|');
is('new bout: cleared one by one', [p.show('0Y', '0RY'), p.show('0', '0R'), p.show('0', '0')], ['|', '|', '|']);
is('new bout: its own card', p.show('0', '1Y'), '|Y');
p = piste().next(); p.show('0', '1R'); p.next();
is('new bout: another red card before the old one is cleared', p.show('0', '1RR'), '|R');

p = piste().next(); p.show('2Y', '1R'); p.away();
is('back after a short interruption', p.show('2Y', '1R'), 'Y|R');
is('and then a new red card', p.show('2Y', '1RR'), 'Y|RR');
p = piste().next(); p.show('2Y', '1R'); p.away();
is('restarted without its cards', p.show('0', '0'), 'Y|R');
is('restored in steps', [p.show('2Y', '0'), p.show('2Y', '1R')], ['Y|R', 'Y|R']);
is('withdrawn after that', p.show('2Y', '1'), 'Y|');

p = piste().next(); p.show('2Y', '1R');
const restarted = piste(); restarted.bout = p.bout;
is('Atlas restarted', restarted.show('2Y', '1R'), 'Y|R');

p = piste().next(); p.show('5Y', '3R'); Bout.updateScore(p.bout, 5, 3);
is('cleared after the end of the bout', p.show('0', '0'), 'Y|R');
is('a black card after the end', p.show('0B', '0'), 'BY|R');

p = piste().next(); p.show('1Y', '0');
const [yellow] = Card.findByBout(p.bout);
Card.withdraw(p.bout, yellow.id, 'op');
is('withdrawn by the operator, still on the display', [p.show('2Y', '0'), p.show('3Y', '1')], ['|', '|']);
is('then also withdrawn on the display, and given again', [p.show('3', '1'), p.show('3Y', '1')], ['|', 'Y|']);
is('withdrawn once in the log', db.prepare("SELECT COUNT(*) n FROM events WHERE bout_id=? AND event_type='card.withdrawn'").get(p.bout).n, 1);

p = piste().next(); p.show('1Y', '0');
Card.change(p.bout, Card.findByBout(p.bout)[0].id, { side: 'right', card: 'yellow', reason: 'x' }, 'op');
is('given to the other fencer by the operator', [list(p.bout), p.show('2Y', '0'), p.reasons()], ['|Y', '|Y', ['x']]);
p = piste().next(); p.show('1Y', '0');
Card.change(p.bout, Card.findByBout(p.bout)[0].id, { side: 'left', card: 'yellow', reason: 'x' }, 'op');
is('only the reason changed: still the same card', [p.show('2Y'), p.show('2')], ['Y|', '|']);

p = piste().next(); Card.add(p.bout, { side: 'left', card: 'yellow' }, 'op');
is('added by hand: stays when the display has none', p.show('1', '0'), 'Y|');
is('added by hand, then also on the device', p.show('1Y', '0'), 'Y|');
refused('a second yellow card', () => Card.add(p.bout, { side: 'left', card: 'yellow' }, 'op'));
refused('a green card',         () => Card.add(p.bout, { side: 'left', card: 'green' }, 'op'));
refused('a card for nobody',    () => Card.add(p.bout, { card: 'red' }, 'op'));
refused('a reason that is no text', () => Card.add(p.bout, { side: 'left', card: 'red', reason: { a: 1 } }, 'op'));
refused('a card of another bout', () => Card.withdraw(newBout(), Card.findByBout(p.bout)[0].id, 'op'));
Card.add(p.bout, { side: 'left', card: 'red', reason: ' ' }, 'op');
is('an empty reason is no reason', Card.findByBout(p.bout).pop().reason, null);

p = piste().next(); p.show('2Y', '1R'); Bout.swapSides(p.bout);
is('sides exchanged on the device', p.show('1R', '2Y'), 'R|Y');
p = piste().next(); p.show('2Y', '0'); Bout.swapSides(p.bout); PisteCards.newBout(p.t, p.bout);
is('sides exchanged in Atlas, the display is unchanged', p.show('2Y', '0'), '|Y');

const relay = PisteCards.start();
PisteCards.newBout(relay, null);
const before = db.prepare('SELECT COUNT(*) n FROM cards').get().n;
is('a team match: no card at an individual bout', [PisteCards.score(relay, null, '1', score('1Y', '1R')), db.prepare('SELECT COUNT(*) n FROM cards').get().n], [false, before]);

console.log(`cards: ${checks} checks, ${fails} failed`);
process.exitCode = fails ? 1 : 0;
