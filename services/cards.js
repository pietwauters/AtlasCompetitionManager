'use strict';
const db    = require('../db');
const Bout  = require('./bouts');
const Event = require('./events');
const CardReasons = require('../lib/cardReasons');

const COLOURS = ['yellow', 'red', 'black'];
const SIDES   = ['left', 'right'];

const stmtInsert = db.prepare(`
  INSERT INTO cards (bout_id, piste_id, side, card, reason, source, on_device, official_referee_id, official_role)
  VALUES (@boutId, @pisteId, @side, @card, @reason, @source, @onDevice, @officialRefereeId, @officialRole)
`);
const stmtFindById      = db.prepare('SELECT * FROM cards WHERE id = ?');
const stmtFindByBout    = db.prepare('SELECT * FROM cards WHERE bout_id = ? AND withdrawn_at IS NULL ORDER BY id');
const stmtFindByPhase   = db.prepare(`
  SELECT c.* FROM cards c JOIN bouts b ON b.id = c.bout_id
  WHERE b.phase_id = ? AND c.withdrawn_at IS NULL ORDER BY c.id
`);
const stmtFindByPiste   = db.prepare('SELECT * FROM cards WHERE piste_id = ? AND withdrawn_at IS NULL ORDER BY id DESC LIMIT ?');
const stmtAllOfKind     = db.prepare('SELECT * FROM cards WHERE bout_id = ? AND side = ? AND card = ? ORDER BY id');
const stmtWithdraw      = db.prepare("UPDATE cards SET withdrawn_at = datetime('now'), on_device = @onDevice WHERE id = @id");
const stmtLink          = db.prepare("UPDATE cards SET on_device = 1, source = 'apparatus', piste_id = ? WHERE id = ?");
const stmtRelease       = db.prepare('UPDATE cards SET on_device = 0 WHERE id = ?');
const stmtReleaseBout   = db.prepare('UPDATE cards SET on_device = 0 WHERE bout_id = ?');
const stmtSetReason     = db.prepare(`
  UPDATE cards SET reason = @reason, official_referee_id = @officialRefereeId, official_role = @officialRole WHERE id = @id
`);
const stmtUpdate        = db.prepare('UPDATE cards SET side = @side, card = @card, reason = @reason WHERE id = @id');

const stmtWeapon        = db.prepare(`
  SELECT c.weapon FROM bouts b JOIN phases ph ON ph.id = b.phase_id
  JOIN competitions c ON c.id = ph.competition_id WHERE b.id = ?
`);

const refuse  = (message, status = 400) => Object.assign(new Error(message), { status });
const summary = (c) => ({ card_id: c.id, side: c.side, card: c.card, reason: c.reason });

function log(bout, type, side, actor, payload) {
  Event.record({ competition_id: bout.competition_id, phase_id: bout.phase_id, bout_id: bout.id,
                 event_type: type, actor, side, payload });
}

function insert(values) {
  const { lastInsertRowid } = stmtInsert.run({
    boutId: null, pisteId: null, reason: null, onDevice: 0, officialRefereeId: null, officialRole: null, ...values });
  return stmtFindById.get(lastInsertRowid);
}

function checkManual(boutId, { side, card, reason }, exceptId = null) {
  if (!SIDES.includes(side))    throw refuse('Choose the fencer.');
  if (!COLOURS.includes(card))  throw refuse('Choose the colour of the card.');
  if (reason != null && (typeof reason !== 'string' || reason.length > 200)) throw refuse('That reason is too long.');
  // A second offence of the first group is a red card, and a black card ends it (t.170).
  if (card !== 'red' && stmtAllOfKind.all(boutId, side, card).some((c) => !c.withdrawn_at && c.id !== exceptId)) {
    throw refuse(`This fencer already has a ${card} card in this bout.`);
  }
}

const boutWithFencers = (id) => {
  const bout = Bout.findById(id);
  if (!bout) throw refuse('Bout not found.', 404);
  if (!bout.left_id || !bout.right_id) throw refuse('This bout does not have two fencers.');
  return bout;
};

const activeCard = (boutId, id) => {
  const card = stmtFindById.get(id);
  if (!card || card.bout_id !== Number(boutId) || card.withdrawn_at) throw refuse('Card not found.', 404);
  return card;
};

const Card = {
  findByBout(boutId)              { return stmtFindByBout.all(boutId); },
  findByPhase(phaseId)            { return stmtFindByPhase.all(phaseId); },
  findByPiste(pisteId, limit = 20) { return stmtFindByPiste.all(pisteId, limit); },

  // ── By an operator ──
  forEditing(boutId) {
    const bout = boutWithFencers(boutId);
    return { cards: stmtFindByBout.all(bout.id), reasons: CardReasons.forWeapon(stmtWeapon.get(bout.id)?.weapon) };
  },

  add: db.transaction((boutId, { side, card, reason }, by) => {
    const bout = boutWithFencers(boutId);
    checkManual(bout.id, { side, card, reason });
    const added = insert({ boutId: bout.id, side, card, reason: reason?.trim() || null, source: 'manual' });
    log(bout, 'card.added', side, 'manual', { by, ...summary(added) });
    return added;
  }),

  change: db.transaction((boutId, id, { side, card, reason }, by) => {
    const bout   = boutWithFencers(boutId);
    const before = activeCard(boutId, id);
    checkManual(bout.id, { side, card, reason }, before.id);
    const values = { side, card, reason: reason?.trim() || null };
    if ((side !== before.side || card !== before.card) && before.on_device) {
      // The device keeps showing the original, which must not come back as a new card.
      stmtWithdraw.run({ id: before.id, onDevice: 1 });
      const { lastInsertRowid } = stmtInsert.run({ boutId: bout.id, pisteId: before.piste_id, ...values, source: 'manual',
        onDevice: 0, officialRefereeId: before.official_referee_id, officialRole: before.official_role });
      id = lastInsertRowid;
    } else {
      stmtUpdate.run({ id, ...values });
    }
    const after = stmtFindById.get(id);
    log(bout, 'card.changed', side, 'manual', { by, before: summary(before), after: summary(after) });
    return after;
  }),

  withdraw: db.transaction((boutId, id, by) => {
    const bout = boutWithFencers(boutId);
    const card = activeCard(boutId, id);
    stmtWithdraw.run({ id, onDevice: card.on_device });
    log(bout, 'card.withdrawn', card.side, 'manual', { by, ...summary(card) });
  }),

  // ── From the e-scoresheet: the reason for a card that is normally already here ──
  recordReason: db.transaction(({ boutId, pisteId, side, card, reason, officialRefereeId, officialRole }) => {
    const official = { officialRefereeId: officialRefereeId || null, officialRole: officialRole || null };
    const open = boutId ? stmtAllOfKind.all(boutId, side, card).filter((c) => !c.withdrawn_at) : [];
    // Yellow and black exist once, so a second message corrects the reason.
    const target = open.filter((c) => !c.reason).pop() || (card !== 'red' ? open.pop() : null);
    if (!target) return insert({ boutId, pisteId, side, card, reason, source: 'scoresheet', ...official });
    stmtSetReason.run({ id: target.id, reason, ...official });
    return stmtFindById.get(target.id);
  }),

  // ── From the scoring device ──
  // `count` is how many of these cards it shows for this bout. `returned`: it was away since
  // the last message, so what is missing may be lost rather than withdrawn.
  // Returns true if the list changed.
  syncDevice: db.transaction(({ boutId, pisteId, side, card, count, returned, adopt }) => {
    const bout = Bout.findById(boutId);
    if (!bout) return false;
    const all   = stmtAllOfKind.all(boutId, side, card);
    // Withdrawn by an operator last: those are the first to go when the device shows fewer.
    const shown = all.filter((c) => c.on_device).sort((a, b) => !!a.withdrawn_at - !!b.withdrawn_at);
    let changed = false;

    for (let i = shown.length; i < count; i++) {
      const known = all.find((c) => !c.on_device && !c.withdrawn_at &&
        (card !== 'red' || c.source === 'scoresheet' || (adopt && c.source !== 'manual')));
      if (known) { stmtLink.run(pisteId, known.id); known.on_device = 1; continue; }
      const added = insert({ boutId, pisteId, side, card, source: 'apparatus', onDevice: 1 });
      log(bout, `card.${card}`, side, 'apparatus', { card_id: added.id });
      changed = true;
    }

    const surplus = shown.slice(count).reverse();
    for (const c of surplus) {
      if (returned || bout.status === 'finished' || c.withdrawn_at) { stmtRelease.run(c.id); continue; }
      stmtWithdraw.run({ id: c.id, onDevice: 0 });
      log(bout, 'card.withdrawn', side, 'apparatus', summary(c));
      changed = true;
    }
    return changed;
  }),

  // The device starts this bout without cards.
  releaseBout(boutId) { stmtReleaseBout.run(boutId); },
};

module.exports = Card;
