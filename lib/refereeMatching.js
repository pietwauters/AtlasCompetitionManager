'use strict';
const { maxBipartiteMatching, findDeficientSet, minCostAssignment } = require('./bipartiteMatching');

function parseSeparation(value) {
  return (value || '').split(',').map(s => s.trim()).filter(Boolean);
}

// Number of active referee_separation criteria this referee violates
// against a pool's fencers. A referee with no club is neutral for the
// `club` criterion — an unaffiliated/independent referee never "shares a
// club" with anyone, regardless of the fencers' own clubs.
function conflictCount(referee, fencers, criteria) {
  let n = 0;
  for (const c of criteria) {
    if (c === 'nationality') {
      if (referee.nationality && fencers.some(f => f.nationality === referee.nationality)) n++;
    } else if (c === 'club') {
      if (referee.club_id && fencers.some(f => f.club_id === referee.club_id)) n++;
    }
  }
  return n;
}

// Cost of a pool getting a referee with `conflicts` violated criteria, chosen
// so that minimizing total cost first maximizes fully clean assignments and
// only then minimizes pools with more than one violated criterion:
// (P+1) outweighs the at-most-P extra units the severity term can add up to.
function conflictCost(conflicts, poolCount) {
  return conflicts === 0 ? 0 : poolCount + conflicts;
}

const boutsForSize = size => (size * (size - 1)) / 2;
const poolBouts = pool => boutsForSize(pool.size ?? pool.fencers.length);

// Assignment costs in three strict tiers, each outweighing everything below it:
// conflicts, then (only when referees are scarce) covering larger pools first,
// since a smaller pool can wait for the previous flight, then workload. Workload
// is convex in a referee's total bouts, which picks the least-loaded referees
// and pairs the largest pool with the lightest of them. The pool's own bouts
// squared is left out because it would favour covering small pools.
function assignmentCosts(pools, referees, conflicts, load) {
  const bouts = pools.map(poolBouts);
  const loads = referees.map(r => load?.get(r.referee_id) || 0);
  const workload = (i, j) => loads[j] * loads[j] + 2 * loads[j] * bouts[i];
  const covered = Math.min(pools.length, referees.length);
  const largest = Math.max(...bouts);
  const scarce = pools.length > referees.length;

  let maxWorkload = 0;
  pools.forEach((_, i) => referees.forEach((_r, j) => { maxWorkload = Math.max(maxWorkload, workload(i, j)); }));
  const sizeScale = covered * maxWorkload + 1;
  const conflictScale = (covered * largest + 1) * sizeScale;

  return pools.map((_, i) => referees.map((_r, j) =>
    conflictCost(conflicts[i][j], pools.length) * conflictScale
    + (scarce ? largest - bouts[i] : 0) * sizeScale
    + workload(i, j)));
}

// Which nationalities/clubs a new referee would need to avoid to be clean
// for this pool — the actual, concrete answer to "what referee do I need to
// go find," not just an abstract conflict count.
function poolAttributes(pool) {
  const nationalities = [...new Set(pool.fencers.map(f => f.nationality).filter(Boolean))];
  const clubMap = new Map();
  for (const f of pool.fencers) {
    if (f.club_id) clubMap.set(f.club_id, f.club_name);
  }
  return {
    pool_id: pool.pool_id,
    criteria: pool.criteria,
    nationalities,
    clubs: [...clubMap.entries()].map(([club_id, club_name]) => ({ club_id, club_name })),
  };
}

// Hall/König deficiency certificates: for each conflict tolerance, which
// pools are competing for too few referees within that tolerance. Stops at the
// first tolerance that resolves every pool, or once the cluster can already
// draw from the whole roster, since relaxing further cannot help.
function computeShortfalls(pools, referees, conflicts) {
  const shortfalls = [];
  const maxThreshold = pools.reduce((m, p) => Math.max(m, p.criteria.length), 0);
  for (let threshold = 0; threshold <= maxThreshold; threshold++) {
    const adjacency = pools.map((_, i) => {
      const out = [];
      referees.forEach((_r, j) => { if (conflicts[i][j] <= threshold) out.push(j); });
      return out;
    });
    const matchLeft = maxBipartiteMatching(pools.length, referees.length, adjacency);
    if (!matchLeft.includes(-1)) break;

    const { S, T } = findDeficientSet(pools.length, referees.length, adjacency, matchLeft);
    shortfalls.push({
      threshold,
      pools: S.map(i => poolAttributes(pools[i])),
      compatible_referee_ids: T.map(i => referees[i].referee_id),
      shortfall: S.length - T.length,
    });
    if (T.length === referees.length) break;
  }
  return shortfalls;
}

// One group of pools fencing at the same time: each referee can take at most
// one pool. Pure, so it also works on simulated pools and referees (see
// services/schedulePlanReferees.js). Callers shuffle both lists beforehand when
// the draw matters (t.50.1's "drawing lots"), which settles any remaining ties.
//
// pools:    [{ pool_id, criteria: ['nationality'|'club', ...], fencers: [{nationality, club_id, club_name}] }]
// referees: [{ referee_id, nationality, club_id }]
//
// load:     optional Map<referee_id, bouts already worked>
//
// Guarantees, in priority order: min(pools, referees) pools covered, then the
// most fully clean assignments, then the fewest pools violating both criteria.
// Workload never overrides any of these.
function solveAssignment(pools, referees, { load } = {}) {
  if (!pools.length) return { assigned: [], unassigned: [], shortfalls: [] };

  const conflicts = pools.map(p => referees.map(r => conflictCount(r, p.fencers, p.criteria)));
  const matchRow = minCostAssignment(assignmentCosts(pools, referees, conflicts, load));

  const assigned = [];
  const unassigned = [];
  pools.forEach((pool, i) => {
    const j = matchRow[i];
    if (j === -1) { unassigned.push(pool.pool_id); return; }
    assigned.push({ pool_id: pool.pool_id, referee_id: referees[j].referee_id, conflicts: conflicts[i][j] });
  });

  return { assigned, unassigned, shortfalls: computeShortfalls(pools, referees, conflicts) };
}

module.exports = { parseSeparation, conflictCount, conflictCost, boutsForSize, solveAssignment };
