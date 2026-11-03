'use strict';
// Flight planning: which pools start together. Pure, no DB access.
//
// A flight lasts as long as its longest pool, so the planned day depends on how
// many flights contain the largest pools. Smaller pools in a later flight have
// slack against that flight's longest pool, which lets them absorb a late pool
// from the flight before; in flight 1 there is nothing to absorb, so that slack
// is wasted. Priorities when choosing flights: clean referees, then no longer
// planned day, then useful slack, then as few changes as possible.
//
// pool: { pool_id, size, criteria, fencers }, referee: { referee_id, nationality, club_id }

const { maxBipartiteMatching, minCostAssignment } = require('./bipartiteMatching');
const { conflictCount, conflictCost } = require('./refereeMatching');

const MAX_RESTARTS = 20;
const DEFAULT_TIME_LIMIT_MS = 1000;
const WASTED_SLACK_WEIGHT = 1000;

const boutsForSize = size => (size * (size - 1)) / 2;

function flightCount(poolCount, pistes) {
  return Math.ceil(poolCount / Math.max(1, pistes));
}

// A referee can only take one pool per flight, so with fewer referees than
// pistes the flights can't use every piste.
function usablePistes(pistes, refereeCount) {
  return refereeCount > 0 ? Math.max(1, Math.min(pistes, refereeCount)) : Math.max(1, pistes);
}

function largestFirst(pools, perFlight) {
  const sorted = [...pools].sort((a, b) => b.size - a.size || (a.pool_number ?? 0) - (b.pool_number ?? 0));
  const flights = [];
  for (let i = 0; i < sorted.length; i += perFlight) {
    flights.push(sorted.slice(i, i + perFlight).map(p => p.pool_id));
  }
  return flights;
}

function createScorer({ pools, fixedPools, referees, pistes, baseline }) {
  const poolById = new Map([...pools, ...fixedPools].map(p => [p.pool_id, p]));
  const conflictsById = new Map(
    [...poolById.values()].map(p => [p.pool_id, referees.map(r => conflictCount(r, p.fencers, p.criteria))])
  );
  const fixedByFlight = new Map();
  for (const p of fixedPools) {
    if (!fixedByFlight.has(p.flight)) fixedByFlight.set(p.flight, []);
    fixedByFlight.get(p.flight).push(p.pool_id);
  }
  const homeFlight = new Map();
  (baseline || []).forEach((ids, f) => ids.forEach(id => homeFlight.set(id, f)));

  const memo = new Map();
  function refereeScore(flightNumber, ids) {
    const group = [...ids, ...(fixedByFlight.get(flightNumber) || [])];
    const key = flightNumber + ':' + [...ids].sort((a, b) => a - b).join(',');
    if (memo.has(key)) return memo.get(key);
    const rows = group.map(id => conflictsById.get(id));
    const costs = rows.map(row => row.map(c => conflictCost(c, group.length)));
    const match = minCostAssignment(costs);
    const out = { unassigned: 0, conflicted: 0, severe: 0 };
    match.forEach((j, i) => {
      if (j === -1) { out.unassigned++; return; }
      if (rows[i][j] >= 1) out.conflicted++;
      if (rows[i][j] >= 2) out.severe++;
    });
    memo.set(key, out);
    return out;
  }

  function plannedBouts(flights) {
    return flights.reduce((sum, ids) =>
      sum + (ids.length ? Math.max(...ids.map(id => boutsForSize(poolById.get(id).size))) : 0), 0);
  }

  function slackPenalty(flights) {
    let penalty = 0;
    flights.forEach((ids, f) => {
      if (!ids.length) return;
      const largest = Math.max(...ids.map(id => poolById.get(id).size));
      const slack = ids.filter(id => poolById.get(id).size < largest).length;
      penalty += f === 0 ? slack * WASTED_SLACK_WEIGHT : slack * slack;
    });
    return penalty;
  }

  function score(flights) {
    const totals = { unassigned: 0, conflicted: 0, severe: 0 };
    flights.forEach((ids, f) => {
      const s = refereeScore(f + 1, ids);
      totals.unassigned += s.unassigned;
      totals.conflicted += s.conflicted;
      totals.severe += s.severe;
    });
    let moved = 0;
    flights.forEach((ids, f) => ids.forEach(id => { if (homeFlight.has(id) && homeFlight.get(id) !== f) moved++; }));
    return { ...totals, planned_bouts: plannedBouts(flights), slack_penalty: slackPenalty(flights), moved };
  }

  return { score, plannedBouts, slackPenalty, pistes };
}

const refereeVector = s => [s.unassigned, s.conflicted, s.severe];
const fullVector = s => [...refereeVector(s), s.planned_bouts, s.slack_penalty, s.moved];

function isBetter(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

function* neighbours(flights, pistes) {
  for (let f = 0; f < flights.length; f++) {
    for (let g = f + 1; g < flights.length; g++) {
      for (let i = 0; i < flights[f].length; i++) {
        for (let j = 0; j < flights[g].length; j++) {
          const next = flights.map(ids => ids.slice());
          [next[f][i], next[g][j]] = [next[g][j], next[f][i]];
          yield next;
        }
      }
    }
  }
  for (let f = 0; f < flights.length; f++) {
    for (let g = 0; g < flights.length; g++) {
      if (f === g || flights[g].length >= pistes || flights[f].length <= 1) continue;
      for (let i = 0; i < flights[f].length; i++) {
        const next = flights.map(ids => ids.slice());
        next[g].push(next[f].splice(i, 1)[0]);
        yield next;
      }
    }
  }
}

// Steepest descent: take the best single swap or move until none improves.
function hillClimb(start, { scorer, vector, allowed, deadline }) {
  let current = start;
  let currentVector = vector(scorer.score(current));
  for (;;) {
    let best = null;
    let bestVector = currentVector;
    for (const next of neighbours(current, scorer.pistes)) {
      if (Date.now() > deadline) return current;
      if (allowed && !allowed(next)) continue;
      const v = vector(scorer.score(next));
      if (isBetter(v, bestVector)) { best = next; bestVector = v; }
    }
    if (!best) return current;
    current = best;
    currentVector = bestVector;
  }
}

function perturb(flights, scorer, allowed, rng) {
  const options = [...neighbours(flights, scorer.pistes)].filter(n => !allowed || allowed(n));
  return options.length ? options[Math.floor(rng() * options.length)] : flights;
}

// Upper bound on clean assignments over every possible arrangement: a referee
// can do at most one pool per flight, so give each one a slot per flight. If
// this can't cover a pool cleanly, no arrangement can. Also returns the
// matching, from which rotationFlights builds a real arrangement.
function relaxedMatching(pools, referees, flightTotal) {
  const adjacency = pools.map(p => {
    const out = [];
    referees.forEach((r, j) => {
      if (conflictCount(r, p.fencers, p.criteria) !== 0) return;
      for (let c = 0; c < flightTotal; c++) out.push(j * flightTotal + c);
    });
    return out;
  });
  const match = maxBipartiteMatching(pools.length, referees.length * flightTotal, adjacency);
  return { match, cleanCount: match.filter(m => m !== -1).length };
}

// Dealing pools grouped by referee into flights in rotation never gives one
// referee two pools in a flight, since each has at most flightTotal pools.
function rotationFlights(pools, match, flightTotal) {
  const order = pools
    .map((p, i) => ({ id: p.pool_id, group: match[i] === -1 ? Infinity : Math.floor(match[i] / flightTotal) }))
    .sort((a, b) => a.group - b.group);
  const flights = Array.from({ length: flightTotal }, () => []);
  order.forEach((p, i) => flights[i % flightTotal].push(p.id));
  return flights;
}

function describe(flights, scorer) {
  const s = scorer.score(flights);
  return { flights, ...s };
}

// Scores an arrangement that already exists, e.g. the stored flights.
function evaluateFlights({ pools, fixedPools = [], referees, flights }) {
  return createScorer({ pools, fixedPools, referees, pistes: Infinity }).score(flights);
}

// pools: this phase's pools; fixedPools: pools of other phases sharing the
// referees, with their own { flight }, which stay put but count in the scoring.
function planFlights({ pools, fixedPools = [], referees, pistes, timeLimitMs = DEFAULT_TIME_LIMIT_MS, rng = Math.random }) {
  const used = usablePistes(pistes, referees.length);
  const start = largestFirst(pools, used);
  const flightTotal = start.length;
  const base = { pistes_requested: pistes, pistes_used: used, flight_count: flightTotal, referee_count: referees.length };

  const spreadScorer = createScorer({ pools, fixedPools: [], referees: [], pistes: used });
  const baselinePlanned = spreadScorer.plannedBouts(start);
  const sameDay = flights => spreadScorer.plannedBouts(flights) <= baselinePlanned;

  // Spreading never costs planned time; it only uses slack that already exists.
  const spread = hillClimb(start, {
    scorer: spreadScorer,
    vector: s => [s.slack_penalty],
    allowed: sameDay,
    deadline: Date.now() + timeLimitMs,
  });

  const scorer = createScorer({ pools, fixedPools, referees, pistes: used, baseline: spread });
  const relaxed = relaxedMatching(pools, referees, flightTotal);
  const defaultPlan = describe(spread, scorer);
  const reachedBound = s => s.unassigned === 0 && s.conflicted === pools.length - relaxed.cleanCount;

  let best = spread;
  let bestScore = defaultPlan;
  if (referees.length && (bestScore.conflicted > 0 || bestScore.unassigned > 0)) {
    const deadline = Date.now() + timeLimitMs;
    const options = { scorer, vector: fullVector, allowed: sameDay, deadline };
    let from = spread;
    for (let attempt = 0; attempt <= MAX_RESTARTS && Date.now() <= deadline; attempt++) {
      const result = hillClimb(from, options);
      const s = scorer.score(result);
      if (isBetter(fullVector(s), fullVector(bestScore))) { best = result; bestScore = s; }
      if (reachedBound(bestScore)) break;
      from = perturb(perturb(best, scorer, sameDay, rng), scorer, sameDay, rng);
    }
  }

  // Ignoring day length can only help referees, so this is offered separately.
  let longerDay = null;
  if (referees.length && !reachedBound(bestScore)) {
    const rotated = rotationFlights(pools, relaxed.match, flightTotal);
    const improved = hillClimb(rotated, {
      scorer,
      vector: s => [...refereeVector(s), s.planned_bouts, s.slack_penalty],
      deadline: Date.now() + timeLimitMs,
    });
    const s = scorer.score(improved);
    if (isBetter(refereeVector(s), refereeVector(bestScore))) {
      if (s.planned_bouts <= baselinePlanned) { best = improved; bestScore = s; }
      else longerDay = { flights: improved, ...s };
    }
  }

  return {
    ...base,
    default_plan: defaultPlan,
    proposal: { flights: best, ...bestScore },
    longer_day: longerDay,
    max_clean_possible: relaxed.cleanCount,
    pool_count: pools.length,
    proven_best: reachedBound(bestScore),
  };
}

module.exports = { planFlights, evaluateFlights, flightCount, usablePistes, largestFirst, boutsForSize };
