'use strict';
const db = require('../db');
const { planFlights, evaluateFlights } = require('../lib/poolFlights');
const { loadSolveInput } = require('./poolRefereeAssignment');

const stmtPhaseById = db.prepare('SELECT * FROM phases WHERE id = ?');
const stmtClearFlights = db.prepare('UPDATE pools SET flight = NULL WHERE phase_id = ?');
const stmtSetFlight = db.prepare('UPDATE pools SET flight = ? WHERE id = ? AND phase_id = ?');
const stmtSetBuffer = db.prepare('UPDATE phases SET flight_buffer_minutes = ? WHERE id = ?');
const stmtSetLocked = db.prepare('UPDATE phases SET flights_locked = ? WHERE id = ?');

function requirePoolPhase(phaseId) {
  const phase = stmtPhaseById.get(phaseId);
  if (!phase) throw Object.assign(new Error('Phase not found'), { status: 404 });
  if (phase.type !== 'pool') throw Object.assign(new Error('Phase is not a pool phase'), { status: 400 });
  return phase;
}

// Splits the solve input into this phase's pools and those of phases it shares
// referees with, which only count if they have flights of their own.
function loadInput(phaseId, sharedPhaseIds) {
  const id = Number(phaseId);
  const others = sharedPhaseIds.filter(other => other !== id);
  const { pools, referees } = loadSolveInput([id, ...others]);
  return {
    referees,
    pools: pools.filter(p => p.phase_id === id),
    fixedPools: pools.filter(p => p.phase_id !== id && p.flight != null),
  };
}

function storedFlights(pools) {
  if (!pools.length || pools.some(p => p.flight == null)) return null;
  const flights = [];
  for (const p of pools) {
    (flights[p.flight - 1] = flights[p.flight - 1] || []).push(p.pool_id);
  }
  return Array.from(flights, ids => ids || []);
}

const PoolFlights = {
  // The stored flights and how they score against the current roster.
  status(phaseId, sharedPhaseIds = []) {
    const phase = requirePoolPhase(phaseId);
    const { pools, fixedPools, referees } = loadInput(phaseId, sharedPhaseIds);
    const flights = storedFlights(pools);
    return {
      locked: !!phase.flights_locked,
      buffer_minutes: phase.flight_buffer_minutes,
      referee_count: referees.length,
      flights,
      score: flights ? evaluateFlights({ pools, fixedPools, referees, flights }) : null,
    };
  },

  propose(phaseId, pistes, sharedPhaseIds = []) {
    requirePoolPhase(phaseId);
    if (!Number.isInteger(pistes) || pistes < 1) {
      throw Object.assign(new Error('pistes must be a positive whole number'), { status: 400 });
    }
    const { pools, fixedPools, referees } = loadInput(phaseId, sharedPhaseIds);
    if (!pools.length) throw Object.assign(new Error('This phase has no pools'), { status: 400 });
    return planFlights({ pools, fixedPools, referees, pistes });
  },

  save(phaseId, flights, bufferMinutes) {
    const phase = requirePoolPhase(phaseId);
    if (phase.flights_locked) {
      throw Object.assign(new Error('Flights are locked because the schedule is published. Unlock them first.'), { status: 409 });
    }
    if (!Array.isArray(flights)) throw Object.assign(new Error('flights must be an array'), { status: 400 });
    const buffer = bufferMinutes === undefined ? phase.flight_buffer_minutes : Number(bufferMinutes);
    if (!Number.isInteger(buffer) || buffer < 0) {
      throw Object.assign(new Error('buffer_minutes must be zero or a positive whole number'), { status: 400 });
    }

    const { pools } = loadInput(phaseId, []);
    if (flights.length) {
      const expected = pools.map(p => p.pool_id).sort((a, b) => a - b);
      const given = flights.flat().map(Number).sort((a, b) => a - b);
      if (JSON.stringify(expected) !== JSON.stringify(given)) {
        throw Object.assign(new Error('flights must contain every pool of this phase exactly once'), { status: 400 });
      }
    }

    db.transaction(() => {
      stmtClearFlights.run(phase.id);
      flights.forEach((ids, f) => ids.forEach(id => stmtSetFlight.run(f + 1, Number(id), phase.id)));
      stmtSetBuffer.run(buffer, phase.id);
    })();
    return this.status(phaseId);
  },

  setLocked(phaseId, locked) {
    const phase = requirePoolPhase(phaseId);
    stmtSetLocked.run(locked ? 1 : 0, phase.id);
    return this.status(phaseId);
  },
};

module.exports = PoolFlights;
