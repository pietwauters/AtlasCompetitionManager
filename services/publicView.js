'use strict';
// What anybody on the network may see (routes/public.js): field by field, so that a column
// added elsewhere never becomes public by itself.
const Competition = require('./competitions');
const Pipeline    = require('./pipeline');
const Results     = require('./results');
const Settings    = require('./settings');
const Team        = require('./teams');

const pick = (row, fields) => Object.fromEntries(fields.map((f) => [f, row[f] ?? null]));

const COMPETITION = ['id', 'name', 'weapon', 'gender', 'is_team'];
const RESULT      = ['place', 'place_label', 'competitor_id', 'de_seed', 'first_name', 'last_name', 'club', 'note'];
const FENCER      = ['competitor_id', 'first_name', 'last_name', 'nationality', 'club_name'];
const ASSIGNMENT  = ['strip_number', 'scheduled_start', 'slot_type', 'pool_number', 'bracket', 'tableau', 'partition',
                     'left_team_name', 'right_team_name'];
const SLOT        = ['type', 'competition_name', 'pool_number', 'tableau', 'partition', 'left_team_name', 'right_team_name'];

const PublicView = {
  competitions() {
    return Competition.findAll({}).map((c) => pick(c, COMPETITION));
  },

  competition(id) {
    const c = Competition.findById(id);
    return c ? pick(c, COMPETITION) : null;
  },

  results(id) {
    return Results.getCompetitionResults(id).map((r) => pick(r, RESULT));
  },

  teamResults(id) {
    return Team.results(id).map((t) => ({
      ...pick(t, ['id', 'name', 'club_name', 'final_rank']),
      members: t.members.map((m) => pick(m, ['first_name', 'last_name', 'role'])),
    }));
  },

  fencerSchedule(id) {
    return Pipeline.fencersForCompetition(id).filter((f) => f.assignment)
      .map((f) => ({ ...pick(f, FENCER), assignment: pick(f.assignment, ASSIGNMENT) }));
  },

  officialSchedule() {
    return Pipeline.findAllStrips().flatMap((strip) => strip.slots
      .filter((slot) => slot.status !== 'done')
      .flatMap((slot) => (slot.officials || []).map((o) => ({
        ...pick(o, ['role', 'first_name', 'last_name']),
        strip_number: strip.strip_number, scheduled_start: slot.scheduled_start, slot: pick(slot, SLOT),
      }))));
  },

  // Only the name of the machine: the page chooses the port, and an address can hold a password.
  brokerHost() {
    try { return new URL(Settings.effectiveBrokerUrl()).hostname; } catch { return 'openpiste.local'; }
  },
};

module.exports = PublicView;
