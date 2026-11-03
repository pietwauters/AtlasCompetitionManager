'use strict';
const db                 = require('../db');
const Pool               = require('./pools');
const Pipeline           = require('./pipeline');
const Competition        = require('./competitions');
const CompetitionReferee = require('./competitionReferees');
const { parseSeparation, boutsForSize, solveAssignment } = require('../lib/refereeMatching');

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const stmtPhaseById = db.prepare('SELECT * FROM phases WHERE id = ?');
const stmtPoolActivity = db.prepare(`
  SELECT
    (SELECT COUNT(*) FROM bouts b WHERE b.pool_id = @pool_id) AS bouts_total,
    (SELECT COUNT(*) FROM bouts b WHERE b.pool_id = @pool_id AND b.status = 'finished') AS bouts_finished,
    (SELECT COUNT(*) FROM bouts b WHERE b.pool_id = @pool_id AND b.status <> 'pending') AS bouts_started,
    (SELECT COUNT(*) FROM pipeline_slots s WHERE s.pool_id = @pool_id AND s.status IN ('active', 'done')) AS slots_started
`);
const stmtCombinablePoolPhases = db.prepare(`
  SELECT ph.id AS phase_id, ph.phase_order, ph.status AS phase_status,
         c.id AS competition_id, c.name AS competition_name, c.weapon, c.gender,
         COUNT(p.id) AS pool_count,
         SUM(CASE WHEN p.referee_id IS NOT NULL THEN 1 ELSE 0 END) AS pools_with_referee
  FROM phases ph
  JOIN competitions c ON c.id = ph.competition_id
  LEFT JOIN pools p ON p.phase_id = ph.id
  WHERE c.tournament_id = ? AND ph.type = 'pool'
  GROUP BY ph.id
  ORDER BY c.name, ph.phase_order
`);

// A pool that has started keeps its referee; one still running also keeps that
// referee busy for the rest of its own flight and for the next one.
function poolActivity(poolId) {
  const a = stmtPoolActivity.get({ pool_id: poolId });
  const finished = a.bouts_total > 0 && a.bouts_finished === a.bouts_total;
  return { started: finished || a.bouts_started > 0 || a.slots_started > 0, finished };
}

// Referees booked on any scheduled slot overlapping one of these pools, other
// than the pools being solved themselves. Solving around them is friendlier
// than letting the double-booking check reject the whole run.
function refereesBusyElsewhere(poolIds, allStrips) {
  const solving = new Set(poolIds);
  const slots = allStrips.flatMap(strip => strip.slots);
  const windows = slots.filter(s => solving.has(s.pool_id)).map(Pipeline.slotWindow).filter(Boolean);
  const busy = new Set();
  for (const other of slots) {
    if (solving.has(other.pool_id) || other.status === 'done') continue;
    const w = Pipeline.slotWindow(other);
    if (!w || !windows.some(x => Pipeline.windowsOverlap(x, w))) continue;
    for (const field of Pipeline.ROLE_FIELD_NAMES) {
      if (other[field] != null) busy.add(other[field]);
    }
  }
  return busy;
}

// Bouts each referee is already booked for on the schedule, other than the
// pools of the phases being solved. Those are counted by autoAssign itself,
// since a pool can have a referee without being scheduled on a piste.
function scheduledWorkload(solvingPoolIds, allStrips) {
  const load = new Map();
  for (const slot of allStrips.flatMap(strip => strip.slots)) {
    if (slot.referee_id == null || solvingPoolIds.has(slot.pool_id)) continue;
    load.set(slot.referee_id, (load.get(slot.referee_id) || 0) + (slot.bout_count || 0));
  }
  return load;
}

// Pools with their conflict data, plus the union of every involved
// competition's effective roster (services/competitionReferees.js). With
// presentOnly, a competition with referees checked in draws only from those,
// since on the day only they can actually be assigned. One with nobody checked
// in yet still uses its whole roster.
function loadSolveInput(phaseIds, { presentOnly = false } = {}) {
  const phases = phaseIds.map(id => {
    const phase = stmtPhaseById.get(id);
    if (!phase) throw Object.assign(new Error('Phase ' + id + ' not found'), { status: 404 });
    if (phase.type !== 'pool') throw Object.assign(new Error('Phase ' + id + ' is not a pool phase'), { status: 400 });
    return phase;
  });

  const criteriaByCompId = new Map();
  const refereeById = new Map();
  let usedCheckIns = false;
  for (const phase of phases) {
    if (criteriaByCompId.has(phase.competition_id)) continue;
    const comp = Competition.findById(phase.competition_id);
    criteriaByCompId.set(phase.competition_id, parseSeparation(comp?.referee_separation));
    const roster = CompetitionReferee.findAll(phase.competition_id);
    const present = presentOnly ? roster.filter(r => r.checked_in) : [];
    if (present.length) usedCheckIns = true;
    for (const r of present.length ? present : roster) refereeById.set(r.referee_id, r);
  }

  const pools = [];
  for (const phase of phases) {
    for (const p of Pool.findByPhase(phase.id)) {
      const full = Pool.findById(p.id);
      pools.push({
        pool_id: full.id,
        pool_number: full.pool_number,
        phase_id: phase.id,
        flight: full.flight,
        referee_id: full.referee_id,
        size: full.competitors.length,
        criteria: criteriaByCompId.get(phase.competition_id),
        fencers: full.competitors,
      });
    }
  }
  return { phases, pools, referees: [...refereeById.values()], usedCheckIns };
}

const PoolRefereeAssignment = {
  loadSolveInput,

  // Every pool phase belonging to a competition in this tournament — the
  // candidate list for the "combine competitions" auto-assign UI. Callers
  // decide which of these actually run at the same time (see autoAssign's
  // own doc comment; Atlas has no schedule-aware model for pool phases to
  // verify this automatically yet).
  listCombinablePoolPhases(tournamentId) {
    return stmtCombinablePoolPhases.all(Number(tournamentId));
  },

  // Which of the given phase ids actually belong to a competition in this
  // tournament — used to reject a combined auto-assign request spanning
  // phases from a different tournament before ever calling autoAssign.
  phasesOwnedByTournament(tournamentId, phaseIds) {
    const placeholders = phaseIds.map(() => '?').join(',');
    // dynamic-sql-ok: IN(...) placeholder count varies with phaseIds.length
    return db.prepare(`
      SELECT ph.id FROM phases ph
      JOIN competitions c ON c.id = ph.competition_id
      WHERE c.tournament_id = ? AND ph.id IN (${placeholders})
    `).all(Number(tournamentId), ...phaseIds);
  },


  // Assigns referees flight by flight across one or more phases. Pools in the
  // same flight fence at the same time, so each referee gets at most one pool
  // per flight but can work in several flights. Combined phases are treated as
  // sharing flight numbers: pass several when their flights run together. Pools
  // without a flight count as flight 1, so unplanned phases are one simultaneous
  // group. Each pool keeps its own competition's referee_separation criteria.
  //
  // Safe to re-run on the day: pools already started keep their referee, a
  // referee still on a running pool is left out of that flight and the next, and
  // once referees are checked in only they are drawn. Everything is written in
  // one transaction, so a rejected assignment leaves nothing half done.
  //
  // Per t.50.2, a clean referee is preferred "if possible" (see
  // lib/refereeMatching.js's solveAssignment for what is guaranteed). Among
  // equally clean options, flights are solved in order and each one prefers the
  // referees with the fewest bouts so far, including bouts elsewhere on the
  // schedule. Scarce referees go to the largest pools, as smaller ones can wait.
  //
  // Returns:
  //   assigned:   [{pool_id, referee_id, conflicts}]
  //   unassigned: [pool_id, ...] — no referee left for these pools in their flight
  //   shortfalls: [{flight, threshold, pools, compatible_referee_ids, shortfall}]
  //               — a Hall/König deficiency certificate for every flight and
  //               conflict tolerance that couldn't fully resolve. `pools` is the
  //               cluster competing for too few referees, each entry
  //               {pool_id, criteria, nationalities, clubs}; shortfall =
  //               pools.length - compatible_referee_ids.length is how many more
  //               referees avoiding those nationalities/clubs that flight needs.
  //   flights:    [{flight, pools, referees_available, assigned, conflicted, unassigned}]
  //   flights_planned: false if any pool has no flight yet
  //   kept_started: pools left alone because they had already started
  //   used_check_ins: true if drawn from checked-in referees only
  //   workload:   [{referee_id, bouts}] — every drawable referee's total, heaviest first
  autoAssign(phaseIds) {
    const ids = Array.isArray(phaseIds) ? phaseIds : [phaseIds];
    const empty = { assigned: [], unassigned: [], shortfalls: [], flights: [], flights_planned: true, kept_started: 0, used_check_ins: false, workload: [] };
    if (!ids.length) return empty;

    const { pools, referees, usedCheckIns } = loadSolveInput(ids, { presentOnly: true });
    if (!pools.length) return { ...empty, used_check_ins: usedCheckIns };

    const allStrips = Pipeline.findAllStrips();
    const load = scheduledWorkload(new Set(pools.map(p => p.pool_id)), allStrips);
    const addLoad = (refereeId, bouts) => load.set(refereeId, (load.get(refereeId) || 0) + bouts);
    const groups = new Map();
    const running = [];
    let keptStarted = 0;
    for (const pool of pools) {
      const flight = pool.flight ?? 1;
      const { started, finished } = poolActivity(pool.pool_id);
      if (started) {
        keptStarted++;
        if (pool.referee_id != null) addLoad(pool.referee_id, boutsForSize(pool.size));
        if (!finished && pool.referee_id != null) running.push({ flight, referee_id: pool.referee_id });
        continue;
      }
      if (!groups.has(flight)) groups.set(flight, []);
      groups.get(flight).push(pool);
    }

    const result = { ...empty, flights_planned: pools.every(p => p.flight != null), kept_started: keptStarted, used_check_ins: usedCheckIns };
    for (const flight of [...groups.keys()].sort((a, b) => a - b)) {
      const group = groups.get(flight);
      const busy = refereesBusyElsewhere(group.map(p => p.pool_id), allStrips);
      for (const r of running) {
        if (r.flight === flight || r.flight === flight - 1) busy.add(r.referee_id);
      }
      const available = referees.filter(r => !busy.has(r.referee_id));
      const solved = solveAssignment(shuffle(group), shuffle(available), { load });
      const poolById = new Map(group.map(p => [p.pool_id, p]));
      for (const a of solved.assigned) addLoad(a.referee_id, boutsForSize(poolById.get(a.pool_id).size));
      result.assigned.push(...solved.assigned);
      result.unassigned.push(...solved.unassigned);
      result.shortfalls.push(...solved.shortfalls.map(s => ({ flight, ...s })));
      result.flights.push({
        flight,
        pools: group.length,
        referees_available: available.length,
        assigned: solved.assigned.length,
        conflicted: solved.assigned.filter(a => a.conflicts > 0).length,
        unassigned: solved.unassigned.length,
      });
    }

    result.workload = referees
      .map(r => ({ referee_id: r.referee_id, bouts: load.get(r.referee_id) || 0 }))
      .sort((a, b) => b.bouts - a.bouts);

    db.transaction(() => {
      // Clear first: otherwise a pool still holding last run's referee would
      // make the new assignment look like a double booking.
      for (const group of groups.values()) {
        for (const pool of group) Pool.update(pool.pool_id, { referee_id: null });
      }
      for (const a of result.assigned) Pool.update(a.pool_id, { referee_id: a.referee_id });
    })();
    return result;
  },
};

module.exports = PoolRefereeAssignment;
