# Atlas Competition Manager — CLAUDE.md

This file is the authoritative reference for AI-assisted development on this project.
Read it before touching any code. It overrides default behaviors.

---

## What this project is

**Atlas** is a fencing competition management system built for the
[OpenPiste](https://openpiste.org) ecosystem. Target hardware: Raspberry Pi on
competition day. A competition manager uses it to run pool rounds, direct elimination
tableaux, and publish results.

Part of the broader OpenPiste ecosystem: strip scoreboards and club software communicate
via **OPP2** (OpenPiste Protocol 2, MQTT + JSON). Atlas must eventually speak OPP2.

---

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js + Express | Same as companion `mqtt-web`; runs on Pi |
| Database | SQLite via `better-sqlite3` | Synchronous, zero server process, trivial Pi backup |
| Schema migrations | Numbered `.sql` files in `db/migrations/` | Applied by `db/migrator.js` on every server start |
| Frontend | HTMX + Alpine.js v3, no build step | No transpiler, no bundler; libraries served from `public/js/`, never from a CDN |
| Real-time push | Server-Sent Events (SSE) | Simpler than WebSockets for server→browser |
| Process mgmt | PM2 | Same as `mqtt-web` |

---

## Hard rules — never violate these

### No ORM
**Never** use Sequelize, Prisma, Knex, TypeORM, or any query builder.
A partial Sequelize migration was the direct cause of a full codebase rewrite.
All DB access is raw SQL inside `services/` functions.

### No async DB calls
`better-sqlite3` is synchronous. This is intentional. No `async`/`await` in service files.
Routes may be async only when calling genuinely async things (e.g. file I/O), not DB.

### Prepared statements must be module-level constants
**Never** call `db.prepare()` inside a function or method body.
`better-sqlite3` does not cache `prepare()` calls — every inline call recompiles the SQL.
Benchmarked at **~16x slower** than a module-level statement under load, with GC pressure
that compounds over hours of competition-day use. Always declare statements at the top of
the file, before the service object:

```js
const stmtFind = db.prepare('SELECT * FROM things WHERE id = ?');
const Thing = { findById(id) { return stmtFind.get(id); } };
```

Exception: SQL that is genuinely dynamic at runtime (e.g. a `WHERE` clause built from
optional filters) may call `prepare()` inline, but this should be rare — SQL parameters
(`?` / `@name`) handle the vast majority of variability without dynamic SQL.

### Multiple DB writes that belong together must use a transaction
Any sequence of writes that must succeed or fail as a unit — or that leaves the DB in an
inconsistent intermediate state — must be wrapped in `db.transaction()`:

```js
const doSwap = db.transaction((a, b) => {
  stmtUpdate.run(-9999999, a);   // temp to avoid unique constraint
  stmtUpdate.run(b, a);
  stmtUpdate.run(a, b);
});
doSwap(x, y);
```

The prior failure mode: three bare `db.prepare(...).run(...)` calls for a bout-order swap
left the DB with corrupt `bout_order` values if the process crashed mid-sequence.

### Filesystem reads in request paths must be cached
`fs.readFileSync` / `fs.existsSync` / `JSON.parse` are synchronous and block the event
loop. They are acceptable at module load time, but never inside a function called during
request handling without a module-level cache:

```js
const cache = new Map();
function loadThing(id) {
  if (cache.has(id)) return cache.get(id);
  const val = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  cache.set(id, val);
  return val;
}
```

This applies to rule files (`lib/rules.js`), format files (`services/formats.js`), and
any other JSON config read at runtime.

### SSE writes must be guarded with try/catch
When writing to SSE subscriber sets, always wrap `res.write()` in `try/catch`. A socket
that is destroyed before its `close` event fires will throw synchronously, which would
abort the loop and skip all remaining subscribers without the guard:

```js
for (const res of subs) {
  try { res.write(msg); } catch (_) {}
}
```

This applies to both `emit()` and any keepalive/heartbeat loops.

### Schema changes = new migration file
Adding or changing a column means creating `db/migrations/005_describe_change.sql`.
Never modify existing migration files. Never ALTER tables in application code.

### No new hardcoded colors
`public/css/style.css` defines the app's full color palette as CSS custom properties
(`--clr-brand`, `--clr-surface`, `--clr-danger-bg`, etc. — see its `:root` block), each
with a light and dark value. **Never write a literal hex color in `public/*.html`.**
Reuse an existing `var(--clr-...)` token. If no existing token fits, **ask the user for
explicit authorization before introducing a new color** — then add it to `style.css` as
a proper named token (light + dark value), not an inline literal.

`scripts/check-architecture.sh` enforces this: `scripts/color-debt-baseline.txt` lists
every hardcoded color that already existed when the rule was added (2026-08-30) — those
stay a non-blocking warning. Any hardcoded color **not** in that baseline fails the
check. A genuinely deliberate one-off (a real-world fixed color, like an FIE card color,
that must never theme-swap) gets a `theme-ok` comment on its line instead of a baseline
entry — see the check script's own comments for the full reasoning, including why a
domain-fixed color (FIE t.170 card colors) is not the same thing as a brand color
someone forgot to tokenize.

This was a real, previously-invisible bug, not just a style nit: before the 2026-08-29/30
cleanup, `style.css`'s own shared `.badge`/`.chip` component had zero dark-mode handling,
and the "Running" status badge was unreadable pastel-on-dark as a result.

### Everything must work without internet
Venues without internet are common. A page never loads a script, style, font or image from
another host (`scripts/check-architecture.sh` enforces it); libraries go in `public/js/`,
e.g. `/js/alpinejs.min.js`. Until 2026-12-27, 16 pages, including the scoresheet and the DE
tableau, loaded Alpine from a CDN and were dead without a connection. Solutions must not
depend on one platform: Atlas also has to run on ordinary PCs and laptops.

### The OPP2 spec lives only in OpenPiste/protocols — no local copy
The specification lives only at **https://github.com/OpenPiste/protocols**
(`docs/overview.md`, `docs/level1.md`, `docs/level2.md`, `docs/level3.md`, …). Atlas
keeps **no copy**: the old `docs/level2.md` mirror, its PDF and `scripts/sync-spec.sh`
were removed on 2026-12-20, because a local copy drifts and eventually leads to
mistakes. References such as `docs/level2.md §30.5` in code, comments and docs mean that
file in OpenPiste/protocols, on `main`. Read it there, e.g.
`gh api -H "Accept: application/vnd.github.raw" "repos/OpenPiste/protocols/contents/docs/level2.md?ref=main"`.
Never re-add a copy.

**Any change to the wire protocol itself** (new/changed message fields,
retained/QoS semantics, topic structure, not just Atlas's own code) is a change to
OpenPiste/protocols: a branch there and a PR, which the user merges. Confirm with the
user before opening it. A commit in the Atlas repo is **not** "the spec changing":
only the merge to `OpenPiste/protocols` is. (Learned 2026-07-02, when local spec edits
pushed to Atlas's own repo were taken for the spec update.)

### 3-minute rule
**Stop after ~3 minutes of tool use without producing a user-facing message.**
Report what was tried and where it got stuck. Ask for direction.
Do not keep chaining tool calls hoping something will work — it wastes tokens.

---

## Coding style

```js
'use strict';
const db = require('../db');

// Prepared statements MUST be module-level constants — never inside methods.
// better-sqlite3 does not cache prepare() calls; inlining them recompiles the
// SQL on every invocation and is ~16x slower under load.
const stmtFindById = db.prepare('SELECT * FROM things WHERE id = ?');
const stmtInsert   = db.prepare('INSERT INTO things (name) VALUES (@name)');

const Thing = {
  findById(id) {
    return stmtFindById.get(id);
  },
  create({ name }) {
    const { lastInsertRowid } = stmtInsert.run({ name });
    return this.findById(lastInsertRowid);
  },
};

module.exports = Thing;
```

- `'use strict'` at the top of every file
- CommonJS: `require()` / `module.exports` — no ES module `import`/`export`
- 2-space indentation, single quotes, semicolons
- `snake_case` for DB column names and SQL; `camelCase` for JS variables and function names
- Object literal / repository pattern for all services
- One domain per file in `services/`; one route group per file in `routes/`
- No comments unless the WHY is non-obvious

---

## Domain model

```
Person          — master record (anyone: fencer, referee, coach)
  └─ Fencer     — club member with weapon/licence/ranking
  └─ Referee    — with level/licence

Tournament      — named series of competitions
  └─ Competition — one event (weapon + gender + age category)
       └─ Competitor — a Fencer entered in this Competition
            └─ Phase  — Pool round or DE tableau within this Competition
                 └─ Pool / Bout
```

**Competitor** is the per-competition entity derived from Fencer. It holds
`initial_seed` and `final_rank`. Never conflate Fencer with Competitor.

---

## Phase and rules system

- Each Phase is either **Pool** OR **Direct Elimination** — never mixed
- Phase behavior is fully described by a **JSON rule document** in `rules/`
- Pool rule: pool sizes, advancement %, separation mechanism
- DE rule: touch target, time limit, tableau parameters
- The output ranking of one phase is the input seed order for the next phase
- Multiple pool phases can be combined (aggregate V/M, indicator, touches for seeding)
- The competition manager can always manually override the proposed advancement list

### Pool formation
- FIE serpentine seeding across pools
- Separation: configured per rule file's `poolFormation.separation` array
  (`docs/format-authoring-guide.md` §3).
  **FIE-format rule files must use `["nationality"]` only** — the same array also drives
  which pools get FIE's special nationality-conflict bout-order tables (o.70) in
  `lib/boutOrder.js`, and those are officially nationality-only; including `"club"` risks a
  silent, undetectable deviation from official bout order whenever a same-club, different-
  nationality pair triggers the conflict-handling tables that o.70 never intended for them
  (see `docs/format-system-comparison.md` §7 for the real anomaly that surfaced this).
  `"club"` stays available for non-FIE domestic/club-level rule files. Both shipped FIE
  rule files (`pool-standard.json`, `level-pools.json`) use `["nationality"]` as of
  2026-07-05.
- All valid uniform options shown (e.g. 42 fencers → both 6×7 and 7×6)
- Mixed options (different pool sizes) also shown when they exist

### DE tableau (FIE seeding)
- Tableau size = smallest power of 2 ≥ N competitors
- `buildSeedPositions(T)`: seed 1 at position 1, seed 2 at position T
  Seeds 2 & 3 meet only in the semi-final; 1 & 2 only in the final
- Top (T − N) seeds get byes; byes are auto-finished on phase creation
- `advanceDEWinner` wires the winner into the correct slot of the next round

**WARNING — `buildSeedPositions` is subtle and was implemented wrong once.**
The correct algorithm alternates expansion direction per slot. For T=8 the result
must be `[1, 8, 5, 4, 3, 6, 7, 2]` (seed 1 top, seed 2 bottom, SF is 1v4 and 2v3).

```js
function buildSeedPositions(T) {
  let slots = [1, 2], cur = 2;
  while (cur < T) {
    cur *= 2;
    const next = [];
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (i % 2 === 0) next.push(s, cur + 1 - s);  // odd position: seed first
      else             next.push(cur + 1 - s, s);   // even position: seed last
    }
    slots = next;
  }
  return slots;
}
```

**WARNING — bye distribution.**
Byes go to the **top seeds**, not random positions. In a T=64 tableau with 45
fencers, seeds 46–64 are byes. A bye at position P means the real seed at that
position gets a free pass; there is never a bout between two real competitors
where one of them has a seed number higher than N. The bye slots fall out
naturally from `buildSeedPositions`: any position whose seed > N is a bye.

### Schedule planner — piste eligibility (Phase 1 estimation tool)
The schedule planner (`public/schedule-planner.html`, `services/schedulePlans.js`,
`services/schedulePlanSolver.js`) is a separate, pre-competition "what-if" layout
tool — it estimates a rough day plan from projected headcounts, before any real
phase/pool/bout exists. Full solver reference: `docs/schedule-planner-algorithm.md`
(piste count ranges/opportunistic widening, the fencer-rest minGap formula,
competition piste reservations, the referee-driven piste cap, warnings). This
section covers just the piste-eligibility naming, which is easy to get backwards.
A piste's eligibility for that plan is governed by four `strips` columns
(migrations 040/042): `pools_allowed`, `de_allowed`, `max_de_tableau`,
`min_de_tableau` — edited on `public/strips.html`.

**Tableau size counts down as the competition progresses** — T64 (round of 64)
happens first, T2 (the final) happens last — so naming these columns after
"min"/"max" tableau size reads backwards from the competition's own timeline.
`public/strips.html` labels them by *when in the competition* the piste is OK to
use instead, which is what a director actually thinks in terms of:

- **`max_de_tableau`** ("Usable from", on strips.html) = largest tableau size a
  piste may host = the round it becomes OK to use *from*, onward through every
  smaller round after it. E.g. Podium has `max_de_tableau = 4`: usable from T4
  (semis) through T2 (final), excluded from every bigger/earlier round.
- **`min_de_tableau`** ("Usable until") = smallest tableau size a piste may host =
  the round it stays OK to use *until*, then drops out. E.g. a non-video piste
  with `min_de_tableau = 32`: usable from the start through T32, excluded once a
  round shrinks to T16 or below.

Either bound left blank (`NULL`) means unrestricted on that side; both can combine
on one piste (e.g. `max=32, min=8` — usable for T32 through T8 only). To reserve
the later rounds (T32 down) for a specific subset of pistes (e.g. the ones with
video), set `min_de_tableau` on the *other, regular* pistes — not on the reserved
ones, which are left fully unrestricted and become the only eligible pistes by
elimination once the round shrinks past that point. Enforced in
`schedulePlanSolver.js`'s `isEligible()`.

---

## Known gotchas

### Alpine.js v3 — `x-for` requires a single root element
An `x-for` directive must have exactly one root element in its template. Wrapping
two sibling elements inside a `<template x-if="true">` inside `x-for` silently
fails — Alpine renders only the first element or nothing. Fix: wrap siblings in a
single `<div>` (or use CSS to achieve the layout without extra DOM siblings).

---

## What is built (as of 2026-06-01)

*Full dated build history, bug forensics, and verification detail for every item below
moved to `docs/implementation-log.md` on 2026-08-03 — read it for the "why" and "how it
was found/fixed." This section is a current-status index only.*

### Infrastructure
`db/index.js`, `db/migrator.js`, `server.js` (Express, mounts routes, runs migrations),
`install.sh`/`StartAtBoot.sh`/`DontStartAtBoot.sh`.

### People
People, Fencers, Referees, Clubs, NOCs. CSV import/export. UI: `public/people.html`.

### Competitions
Tournaments, Competitions, Age Categories, Competitors; eligibility filter; auto-seed
from ranking; format picker. **Presence gate on phase creation (2026-07-28):** both the
no-format and format-driven creation paths require `checked_in=1` before a competitor
enters a round. **`referee_separation` flag (2026-07-27):** competition-level
nationality/club referee-neutrality setting — storage/UI only, not yet consumed by
`opp2.html`'s assignment screen; a clubless referee is meant to count as neutral for the
club criterion, no equivalent decided for nationality.

### Referee rosters — tournament + competition (2026-07-27)
`tournament_referees`/`competition_referees` join tables; a competition's effective
roster is the union of its own roster and its tournament's, tagged `via`. UI on
`competition-detail.html` and `tournaments-detail.html`. `opp2.html`'s officiating
dropdowns still pull from every referee in the DB, not scoped to these rosters (deferred).

### Referee roster ranking (2026-07-27)
`rank_order` column (migration 034) models FIE t.50.3's ranked-referee-list; auto-rank-
by-level and manual up/down UI. The actual lot-draw mechanism (drawing referees for a
specific pool/DE-quarter from the ranked list) is not built.

### Pool referee auto-assignment (2026-07-27)
`services/poolRefereeAssignment.js`'s `autoAssign` draws referees from the competition's
roster, minimizing nationality/club conflicts, and reports unassigned pools with Hall/König
shortfall diagnostics (which referees are missing and why). Several competitions' pool rounds
can be solved together. Now works per flight with a weighted assignment; see the next section.

### Pool flights + per-flight referee assignment (2026-11-03)
Flights are decided and published the day before; referees are assigned on the day, so
`pools.flight` is stored (migration 048). `lib/poolFlights.js` (pure) proposes them from
`flights = pools / min(pistes, referees)`: largest pools first, smaller pools spread over
flights 2+ only where that doesn't add a largest-size pool to a flight (no longer planned
day), then rearranged only for cleaner referees. Priority: clean referees, planned day,
slack, fewest moves. A longer day that gets cleaner referees is only ever offered, never
chosen. `proven_best` comes from a relaxation (each referee gets one slot per flight); if it
isn't reached, "no arrangement found" doesn't mean none exists. UI: "Plan flights" on
`phase.html` (`services/poolFlights.js`, `/api/phases/:id/flights*`), with a per-phase buffer
and a lock once published. `opp2-bulk-assign.js` gives each flight one common start.
`PoolRefereeAssignment.autoAssign` solves flight by flight (no flight = flight 1, the old
all-simultaneous behaviour). `lib/refereeMatching.js`'s `solveAssignment` is a weighted
assignment (Hungarian in `lib/bipartiteMatching.js`), not staged matching, which could give
a worse conflict severity; Kuhn remains for the shortfall certificates and the relaxation.
Re-running on the day is safe: started pools keep their referee, referees on running pools
are left out of that flight and the next, referees booked elsewhere are avoided, and once
any are checked in only those are drawn. `opp2-flight-delays.js` suggests moving or swapping
(`Pipeline.swapPoolSlots`) a pool blocked by a late pool. The schedule planner's referee
shortfall is also per flight now. Workload is a tie-break below conflicts: flights are solved
in order, each preferring referees with the fewest bouts so far (including elsewhere on the
schedule), and the result reports each referee's total. It's greedy across flights, not a
global optimum. When referees are scarce the largest pools are covered first, because a
smaller pool can wait for the previous flight. Verified in a sandbox only (solver against
brute force, service flow, headless browser); not yet used at a real competition, on a Pi, or
with live scoring devices.

### Pool phase (complete)
FIE serpentine seeding + separation, FIE official bout order (verified against real FIE
GP XML and 3 vendors), live rankings, simulate, phase close/chaining, combined seeding
across phases. UI: `public/phase.html`, `public/pool.html`. Advancement supports
count/percentage/multiple with `roundTo` and a `minForCut` small-field guard.

### DE phase (complete)
FIE serpentine tableau seeding, all rounds pre-built with byes auto-finished,
`allPlacesFenced`, repechage (Tables D–G with FIE injection seeding — a real
completion bug in heavy-bye draws is fixed and verified). UI: `public/de.html`, with a
narrow-screen per-round accordion.

### DE bracket pre-scheduling & bye handling (complete, 2026-08-26)
Lets a director build a DE phase's strip schedule before the prior stage even closes.
`services/dePhases.js`'s `createSkeleton(compId, ruleDoc, estimatedN, formatStageId)`
builds a real phase with every round's bout rows from just an estimated headcount
(`lib/deFormation.js`'s `buildBracketShape`/`seedRound1` split); `seedSkeleton` fills in
real competitors once the prior stage closes, rejecting a tableau-size mismatch
(`TABLEAU_MISMATCH`, `estimatedN` too close to a power-of-2 boundary — see
`isRiskyEstimate`) rather than silently rebuilding over strip assignments already made.
Auto-triggered on phase close via `services/phases.js`'s `autoSeedSkeletonsIfAny`, called
from **both** `routes/phases.js` and `routes/phasesById.js`'s close routes — `phase.html`
closes through the latter, `competition-detail.html`'s format-plan UI through the
former; the hook must be wired into both or a real close silently never re-seeds.

- **Bye prediction/resolution**: `lib/deFormation.js`'s `predictedByePositions(T, N)`
  (pure seed-position math) flags likely round-1 byes from the estimate before seeding,
  shown as "(predicted bye)" in `opp2.html`'s bulk-assign preview and slot labels — a
  provisional estimate, never used to auto-resolve anything. Once seeded,
  `lib/deSlotMath.js`'s `fillDeByeInfo` reports the real, confirmed byes ("(bye)").
- **Piste allocation follows FIE o.87.1/o.93.2** ("one quarter of the table per piste"):
  `opp2-bulk-assign.js`'s DE bulk-assign splits a round into contiguous chunks, one per
  selected piste — not round-robin-by-bout-index, which aliases badly with the seed-
  doubling recursion's own power-of-2 periodicity whenever the piste count is also a
  power of 2 (found in real use: dumped nearly all byes onto one or two of four pistes).
- **Duration accounting**: a bye takes no real fencing time — `services/pipelineSlots.js`'s
  `withPredictedEnd` discounts confirmed byes from `predicted_end` server-side;
  `opp2-core.js`'s `predictedAdjustedEnd`/`effectiveBoutCount` do the same client-side for
  still-unseeded predicted byes, feeding the Gantt, conflict detection, and recascade.
- **"Remove confirmed byes" button** (`opp2-schedule-ops.js`'s `removeConfirmedByes`)
  bulk-deletes every slot that's wholly a confirmed bye and recascades affected strips.
  Recascade is **contiguity-based, not phase-based**: `_stripSegments` splits a strip's
  slots into runs wherever there's a genuine pre-existing gap (raw, undiscounted timing —
  a bye's own shrunk duration must never be misread as a gap), and only compacts within
  the run that contained the removed slot. A later block scheduled with zero buffer right
  after (e.g. DE round 2 immediately following round 1) cascades forward too; anything
  separated by real slack (a pool block ending well before DE deliberately starts later)
  is left exactly where it is — the same rule applies to the plain single-slot delete and
  move-to-strip actions, not just the bulk one.
- **Virtual slots** (`services/pipelineVirtualSlots.js`, migration 039): a lighter
  placeholder for pool stages, which have no skeleton mechanism yet — reserves strip time
  for a format stage with no real phase, auto-filled in once the phase is created.
- **Clear entire schedule** (`routes/opp2.js` `DELETE /pipeline`, admin-only,
  confirm-gated): wipes every strip's queue, real and virtual/planned slots alike.

Verified end-to-end in an isolated sandbox (throwaway competition/strips/login) driving
the real client-side mixins against the live server for the full pools → DE skeleton →
bulk-assign → simulate/close → remove-byes flow.

### Handedness-aware strip-side placement (2026-07-08)
FIE t.22: a left-hander is always placed on the referee's left when paired against a
right-hander — automatic for every pool/DE bout (`Bout.normalizeHandedness`), plus a
manual referee override (`Bout.swapSides`) exposed over OPP2 via bidirectional
`apparatus/fencers`/`software/fencers` (spec change merged upstream, PR #7). Verified
end-to-end against a real ESP32 firmware implementation. Live-MQTT testing against real
hardware is the one still-open verification gap.

### OPP2 roles/responsibilities discussion — ongoing (started 2026-07-08)
`docs/roles-and-responsibilities-discussion.md` — non-normative draft on which OPP2
element should execute each bout function (intent → executor → state → display model).
Read the file directly.

### OPP2 security and provisioning discussion — started 2026-07-13
`docs/security-provisioning-discussion.md` — non-normative draft on how OPP2 publishers
become authorized. Converged design (Tier A cert-based, Tier B credential-pool) pushed
upstream as PR #10, merged 2026-07-14. Implementation status lives under "Device Pairing
Tiers" in memory / the Tier A and e-scoresheet sections below, not in this doc.

### Standalone e-scoresheet (PWA)
`docs/e-scoresheet-standalone-design.md` — non-normative design doc; read directly for
rationale. Built and verified on real Android + iOS (Safari only) hardware: PWA app
shell, local CA + `openpiste.local` HTTPS, MQTT-over-WebSockets live piste display, card-
reason recording, full feature parity with `public/watch-scoresheet.html` (bout list, pool
matrix, team relay banner). Pairing was rebuilt to the converged Tier A/B design (no
longer ticket-based — see Tier A section below). **Piste-scoping still open:** a paired
e-scoresheet credential can write to any piste's `scoresheet/*` topics, not just the one
it's watching.
**Hosting independence (2026-12-20):** the broker URL is a per-device setting (default
`wss://<page host>:9002`), the card-reason list ships inside the app
(`escoresheet/data/reasons.json`, the only copy; the app only uses the English part), and an update banner offers a reload when a new
service worker takes over. The MQTT library is bundled (`escoresheet/js/vendor/`, mqtt.js 5.15.1, from `node_modules/mqtt/dist`), so nothing loads from a CDN. An "anonymous (testing only)" pairing connects with no
credentials.

### e-Scoresheet network-drop resilience fixes — complete, 2026-07-16
Split the "apparatus online" and "my phone lost WiFi" status badges, made card-reason
detection reconnect-safe (resets on every reconnect rather than diffing across a gap),
and stopped over-trusting `navigator.onLine` as the sole connectivity signal. Real
network-drop testing on a device is still the one open verification gap.

### e-Scoresheet legacy/no-apparatus mode discussion — paused 2026-07-15
`docs/e-scoresheet-legacy-mode-discussion.md` — non-normative, nothing implemented,
paused. Reframed mid-design: brief network instability (worth engineering OPP2
resilience for) and sustained connection loss (no real-time data to protect, needs a
much simpler two-sync-point paper-scoresheet replacement instead) are different
problems. Whichever mode is built, both sync points must be standardized OPP2 messages,
not an Atlas-specific REST call — no such message exists in the spec yet.

### The authenticator — its own repository, a package here (2026-12-30)
The CA, pairing, the Tier B credential pool, the CRL and the setup of the broker are in
**https://github.com/OpenPiste/authenticator** (MIT, public; Atlas had it in `authenticator/` until
then). Atlas uses a fixed release, `openpiste-authenticator` in `package.json`, with its checksum in
`package-lock.json`. Rules:
- **A change to it is made there, never in `node_modules/`.** A tag `v…` there makes the release once
  the tests pass; then change the address in Atlas's `package.json` and run `npm install`.
- npm 12 refuses packages from an address and install scripts unless allowed: `.npmrc`
  (`allow-remote=root`) and `allowScripts` in `package.json`. A new dependency that compiles or
  downloads something at installation has to be added there.
- It never depends on Atlas or on any particular CMS, and has no default data folder:
  `lib/authenticatorPaths.js` sets Atlas's when embedded, so load that before any of its files.
- Atlas's `scripts/generate-tls-cert.sh`, `install-broker-cert.sh`, `provision-broker.sh` and
  `push-tier-a-crl.sh` only call its scripts with Atlas's folders. Embedded command line:
  `node scripts/authenticator-cli.js`.
- Its documents `security-explained.md` and `security-components.md` explain the security to people
  without that background: keep them and their list of open points true when behaviour changes.
- `install.sh` makes it a service on a new installation with the broker on the same machine;
  otherwise `scripts/authenticator-missing.sh` says what to do.

### Tier A (certificate-based) device provisioning — complete, 2026-07-14/15
Implements `docs/deployment.md` §8 (formerly `level2.md` §30.5): embedded/native components authenticate with a TLS
client cert instead of Tier B's username/password, exchanged over reserved
`openpiste/_system/*` topics (request: anyone; response: only Atlas's own identity
`software-cms` — renamed from `openpiste/_provision/*` 2026-12-21, spec PR #71; firmware
and broker ACL have to switch together with Atlas). Built and verified against real ESP32 firmware
hardware — several real bugs found only by pairing an actual device (MQTT message
fragmentation, an ACL gap blocking the response leg, a crash on first successful grant,
a TLS-hostname mismatch, re-provisioning being permanently impossible after first pair,
certificate accumulation, unbounded CRL growth) are all fixed; see the log for root
causes. **CMS self-authentication (2026-07-15):** Atlas's own OPP2 client now also
authenticates via its own cert (CN `software-cms`) rather than publishing `software/*`
anonymously, closing a spoofing gap.

### Authenticator as its own service — built 2026-12-25, tested on the Pi 2026-12-27
Splitting the provisioning authority (CA, tickets, Tier A/B) out of Atlas; plan in
`docs/authenticator-split-plan.md`, this step in `docs/authenticator-step3-design.md`.
Two modes, `AUTHENTICATOR` in `.env`: **service** (own user `openpiste-auth`, systemd,
code in `/opt/openpiste-authenticator`, CA and database in `/var/lib/openpiste-authenticator`)
and **embedded** (default: inside Atlas, data in `data/`). Rules:
- Atlas code uses only `lib/authenticatorLink.js`, never `require('openpiste-authenticator')`:
  that would create an authenticator database in Atlas's own `data/` in service mode.
- Pairing has one page, the authenticator's, and one address in Atlas, `/authenticator/`
  (`routes/authenticator.js`): as a service it forwards to the authenticator's own page on
  port 3444 with its own password; embedded, Atlas serves it to a director. Never add pairing,
  revoking or credentials to Atlas itself: over the socket Atlas may only ask for the
  warnings in its `client.js`'s `METHODS` (`docs/authenticator-step4-design.md`).
- **Who may write without a certificate** is a choice (2026-12-30, `docs/authenticator-paired-only-design.md`):
  `sudo openpiste-authenticator access paired-only|open`. Paired-only is normal and the default for a
  new installation; open is only for testing, and is what an older installation keeps. Announced by
  the presence of `provisioning_tiers` in the authenticator's `connection` message; Atlas reads it in
  `lib/brokerAccess.js` and shows a notice while the system is open.
- Service mode runs a copy: after a new release in `package.json`, run `npm ci` and `sudo bash
  scripts/install-authenticator-service.sh --update` (`sudo update.sh` does it too).

### Certificates that don't expire unnoticed (`docs/authenticator-certificate-renewal-design.md`)
Needs authenticator 1.2.0. Devices get 3 years (then pair again), a new CA 20. As a service,
`openpiste-authenticator renew` (systemd timer, daily and 3 minutes after every start) renews the
certificates of Atlas and the broker 60 days ahead; embedded that stays by hand, with a warning.
Rules: a renewal never revokes the old certificate; Atlas reads its files again at every reconnect
(`lib/opp2Transport.js`) and for https every hour (`server.js`). Mosquitto's port 9002 only takes a
new certificate at a restart. `renew-ca` gives the CA a new certificate with the same key and exactly
the same name: nothing has to be paired again, but its fingerprint changes.
The page with the CA certificate is the authenticator's (`install.js` in the package, http port 3080 and
`https://…:3444/certificate/`); `routes/certificate.js` sends `/install-cert.html` there, or serves it when
embedded. The e-scoresheet links to it, and says when the CA's fingerprint has changed.
The e-scoresheet pairs with its own "Scan the QR code" (`escoresheet/js/scan.js`, jsQR): on an iPhone the camera
app opens the code in Safari, which shares no data with the app on the home screen.

### Backups — built 2026-12-28 (`docs/authenticator-step5-design.md`)
Two, both in Node only (a venue may have no internet to install a program):
- **Atlas:** `services/backup.js` (admin page, `scripts/backup-atlas.js`,
  `scripts/restore-atlas.sh`). Not encrypted, so it may never hold keys, sessions or device
  passwords: a new table with secrets has to be cleared in `create()`.
- **Authenticator** (in its repository): `backup.js`, `backupFile.js` (scrypt + AES-256-GCM),
  `restore.js` (never loads `db.js`). `openpiste-authenticator restore` also makes new
  certificates for Atlas and the broker, and skips ahead in the certificate numbers.

### Hostname provisioning — complete, 2026-07-15
`scripts/set-hostname.sh`/`restore-hostname.sh` — sets/restores the `openpiste` hostname
`install.sh` had always assumed was already set by hand. Verified in an isolated sandbox
across all branches; never touched the real dev machine's hostname while building it.

### Clean-install broker/NTP provisioning — complete, 2026-07-15
`scripts/provision-broker.sh` — installs Mosquitto and its 4 listeners plus chrony as a
local NTP server, none of which any script had ever actually set up before (the
reference deployment's broker had always been configured by hand). Verified against a
real disposable Mosquitto instance.

### Cross-platform deployment & zero-config Pi onboarding — discussion, started 2026-07-16, resumed 2026-08-23
`docs/cross-platform-deployment-discussion.md` — non-normative brainstorm, nothing
implemented. Covers macOS/Windows native support (app layer is portable, deployment
scripts aren't; mDNS on Windows is the real blocker, not just porting effort), why
Docker-on-desktop doesn't actually solve that blocker, a pre-built Pi image as the
low-risk packaging option, and a zero-Linux-knowledge WiFi setup flow (ethernet-first
via the browser, using the same sudo-script pattern as the CRL/hostname scripts).

### Pi-image first-boot automation — complete, 2026-09-02/03; verified end-to-end on real Pi 4 hardware
`docs/pi-image-quickstart.md` is the authoritative runbook — read it first. Turns the
discussion above's "pre-built Pi image" idea into real, working tooling: flash
Raspberry Pi OS Lite via `rpi-imager`, drop `userconf.txt`/`ssh` onto the boot partition by hand (rpi-imager's own
customisation dialog is broken on the current OS release), then
`scripts/prepare-pi-firstboot.sh <root> <user> [branch]` writes `scripts/atlas-firstboot.sh`
and its systemd unit onto the drive. On first boot that runs `install.sh`, `set-hostname.sh`,
`provision-broker.sh` and, since 2026-12-28, `install-authenticator-service.sh`, which makes the
CA in the authenticator's own folder (never in Atlas's) and all certificates. It runs again at
the next boot until it has succeeded, so **every step has to stay repeatable**. The log holds
the admin PIN and the pairing page's password: root only.

Three real bugs found and fixed via actual hardware testing (see the doc's own
troubleshooting section for full detail): a Pi's clock can start badly wrong on a cold
boot (no RTC), which made `apt` fail Debian's signature checks until NTP caught up —
fixed by ordering the first-boot unit after `time-sync.target`, not just
`network-online.target`; the PM2 daemon `install.sh` starts can get killed by
`systemd-logind`'s session cleanup before `atlas-firstboot.sh`'s final restart, since it
runs inside a transient sudo/PAM session without lingering enabled — fixed with
`loginctl enable-linger`; and nothing was actually setting the hostname to `openpiste`
in the unattended flow (`install.sh`'s own step is interactive-only, and rpi-imager's
dialog is the broken one above) — fixed by calling `set-hostname.sh --yes` explicitly.
`install.sh`'s package list was also trimmed to a genuinely minimal set
(`build-essential`/`python3` only installed on demand if a `better-sqlite3` prebuild
isn't available for the target platform; `p7zip-full`/`sqlite3`/`lsof` dropped
entirely, installable on demand where they're actually used).

One real, practical lesson from testing: cheap/degraded USB flash media can be the
actual bottleneck, not the scripts — one bad drive measured under 1 MB/s write on the
Pi (confirmed via `dd`, independently reproduced far below normal even on a known-good
laptop with the same physical drive) vs. ~21 MB/s for an ordinary fresh drive of the
same class. See `docs/distribution-and-licensing-discussion.md` for why this matters
beyond just testing (shipping known-good storage as part of a future client kit).

### Distribution & licensing — discussion, started 2026-09-03
`docs/distribution-and-licensing-discussion.md` — non-normative brainstorm, nothing
implemented. Golden-image appliance distribution (split a "build once" image carrying
every package from a fast per-unit "personalize on first boot" step; the load-bearing
rule is to never bake per-unit identity — TLS CA key, SSH host keys, `machine-id`,
DB/admin account — into a shared image, or every client's Pi ends up trusting every
other client's) and a first pass at commercial licensing model options, given this
repo is currently public on GitHub.

### Competition formats (complete)
`formats/*.json` shape files + `formats/catalog.json` (named/taggable aliases, 22+
entries) define multi-phase flows with cohorts and exemptions. Covers FIE GP/Worlds/
World Cup, Division 1/2 independent parallel tracks, pool-result-based splits, and the
common club formats — audited against Engarde and FencingTime's full template sets.
Known remaining gaps (parallel Division 1/2 richness beyond straight DE, "tableaux by
levels" for DE, multi-round pool→DE→pool shapes) listed in "What is NOT yet built" below.

### Results
Full competition results combining DE + pool-eliminated fencers, unique ranks except
shared 3rd. Format-driven multi-stage under-counting bug fixed 2026-07-07 (now branches
format-driven vs free-form competitions).

### FIE XML results export — built 2026-09-26 (individual + team)
`services/fieExport.js` (context + root), `services/fieExportPhases.js` (TourDePoules /
PhaseDeTableaux writers), `services/fieExportTeams.js` (Equipes + team DE with relays as
`<Assaut>`), `lib/fieXml.js` (XML primitives) produce a `CompetitionIndividuelle` or
`CompetitionParEquipes` file, grammar version 3.3, per `docs/FIE_XML/`
(`XML_Specifications_FIE_2019.docx` is authoritative; the v18 docx is an older draft of
the same). `GET /api/fie/export/:competitionId`; "⬇ FIE XML" button on `results.html` and
`team-results.html` (shared `public/js/fie-export.js`).
Output validates against `docs/FIE_XML/competitionSchema-v20.xsd` (checked with Python
`lxml`, as is the FencingTime reference file in `docs/GP/`). Mapping decisions worth knowing:
- Each `deLayout.buildSections` section (main / repechage / finals / placement group) is
  one `SuiteDeTableaux` (letters A, B, C…), each round one `Tableau` (ID = letter + size);
  `DestinationDesElimines` comes from `loser_next_bout_id`. Byes keep both `<Tireur>`
  elements, one empty, no score/status (§7.2.11) — Atlas stores a score on bye bouts.
- Exempted (`Statut="X"`) = every exported competitor not in the phase and not knocked out
  earlier (covers a GP's top 16 in the pool round before the final tableau exists);
  skipped for unseeded skeleton phases and for parallel-track formats (no single chain).
  Pool fencers' `RangFinal` is offset behind the exempts, as in FIE reference files.
- Tireurs = everyone who reached a phase, plus checked-in active competitors; withdrawn/
  never-confirmed are left out (check-in is the spec's "confirmation stage").
- IDs: `fie_id` when present; otherwise the local row id, prefixed (`C`/`R`) only when
  other rows in the file do carry fie_ids, so the numbering spaces can't collide.
- Officials per pool and match: bout/slot referee and `referee2` = `P` (two `P` share the
  bouts; who refereed which isn't recorded), `video_assistant` = `V`, assessors = `A` (the
  judges of FIE t.48). Cards → `CartonJaune`/`CartonRouge` counts per side.
- Teams: members are `<Tireur>`s inside each `<Equipe>` (§7.2.8); `Equipe Nation` only
  when every member shares one. Team DE = suite A (main) + suite B (bronze); each started
  relay is an `<Assaut>` whose scores are the match's running totals (5–3, 10–9 … 45–31,
  as in the spec's §7.2.13 example and Engarde's files), not that relay's own touches.
  No team cards: `cards` only links to individual `bouts`, not relays.
Not built: in-competition DNS/DNF/MED/EXC statuses (Atlas doesn't record them yet),
`MatchesDeBarrage`, Italian relay (`TypeCompetition="I"`).

### Cards — built 2026-12-30, not yet tested on the Pi
One list per bout, table `cards` (migration 051, replaces `card_reasons`), shown and corrected on
`pool.html` and `de.html` (`public/js/card-editor.js`, `/api/bouts/:id/cards`, director). The FIE
export counts this list. Rules:
- A device only says which cards it shows, not why that changed. `lib/pisteCards.js` keeps apart: a
  card withdrawn by the referee (withdrawn here too), a new bout (old cards on the display don't
  count), and a device that was away or a finished bout (cards stay). `on_device` marks a row the
  device is showing, so a card withdrawn by an operator doesn't come back with the next message.
- A card without a reason counts. The e-scoresheet's reason is added to the card that is there.
- A card never changes the score. A withdrawn card stays in the table with `withdrawn_at`, and
  every change is in `events` (`card.*`, with `by` for an operator).
- In a team match `state.boutId` is a relay's id: never use it as a bout's id
  (`individualBoutId` in `lib/opp2Client.js`). Until 2026-12-30 reasons and log entries from
  team matches could end up at an unrelated individual bout.
- While the bout is on a scoring device that is online, only the referee changes cards, on the device
  (`OPP2.fencedOn`, refused with 409): a change in Atlas would leave the device and e-scoresheet behind.
- The e-scoresheet drops a reason when the device withdraws its card, and moves reasons along when the
  fencers change sides (`docs/level2.md` §18).
- After opening, unlocking or reconnecting, the e-scoresheet asks for the reason of every card shown
  without one (`askMissedReasons`), except those the referee skipped.
Open: cards of team relays, exclusion after a black card (ranking and tableau).

### Team competitions
Built to a meaningful degree: `services/teamMatches.js`/`teamPhases.js`,
`lib/teamFormation.js`, FIE 9-relay format, team DE bracket + results, OPP2 relay
integration, pipeline scheduling, referee assignment. Known gap: no repechage/
all-places-fenced equivalent for team DE (individual DE has this, team doesn't).

### Strips
CRUD for pistes/strips, inline rename, strip assignment to pools. UI: `public/strips.html`.

### Frontend layout & responsive system (complete as of 2026-07-02)
Five shared layout classes (`.layout-form/-data/-detail/-app/-wide`) in
`public/css/style.css`, driven by available width (never orientation). Dense tables
reflow to cards below 700px. `opp2.html` and `watch-scoresheet.html` got master-detail/
side-by-side interaction changes; DE bracket got a narrow-screen accordion.

### OPP2 design principle — ecosystem independence
Every OPP2 component (apparatus, remote, scoresheet, display, CMS) must be
independently implementable from the spec alone. Consequence: never put Atlas-internal
IDs (`pool_id`, `phase_id`, etc.) into MQTT payloads.

### OPP2 / MQTT integration (foundational layer complete as of 2026-05-31)
Native JSON over MQTT per `docs/level2.md`. TCP on 1883, topic structure
`openpiste/{piste_id}/{publisher}/{message_type}`. Atlas publishes as `software`,
subscribes to `apparatus/*`; correct-ending rules (§23.4) gate ACK/NAK; per-strip
pipeline scheduling with predicted-end computation and an adaptive
`bout_duration_standards` average (built, not yet validated against a real live-MQTT
competition run); officiating roster + decision attribution; referee/official
double-booking detection with schedule-cascade resolution (2026-07-27). See "Key files"
below for the OPP2-specific file list.

### Broker mDNS identity drift detection — complete, 2026-08-24
`lib/brokerIdentityCheck.js` — periodic (every 2 min) check that the broker's
hostname (`openpiste.local` by default, but whatever `opp2_broker_url` actually uses)
still resolves to the same IP Atlas's own OPP2 client is actually connected to
(`lib/opp2Transport.js`'s `getConnectedRemoteAddress()`, read straight off the
underlying `net`/`tls` socket — for a Tier A mTLS connection this is already
cert-validated, so it's ground truth). Broker and CMS can be different devices, so
this deliberately does **not** compare against this machine's own interfaces.
Surfaced in `/api/opp2/status` → `brokerIdentity` and rendered on `admin.html`'s MQTT
Broker card: an always-visible "connected to the broker at {ip}" line, escalating to
a red warning naming both IPs on mismatch. Mitigates (doesn't eliminate — see
`docs/e-scoresheet-standalone-design.md` §3.3.1 for the full threat model and honest
limits) another device on the network answering for the broker's mDNS name; only
catches the passive/lingering case (squatting, an Avahi auto-rename), not an attacker
active at the exact moment of a real connection attempt.

### Renewing the CRL at the broker
`scripts/push-tier-a-crl.sh` holds just the privileged part (copy to `/etc/mosquitto/certs`,
reload), so it alone needs passwordless sudo; the authenticator rewrites the CRL itself first,
under its own user, so no file ends up root-owned. It runs by itself at every start and weekly
(its `crlRenewal.js`), after every revocation, and from the pairing page. As a
service the sudoers rule is installed; embedded, the operator adds it once:
`<app-user> ALL=(root) NOPASSWD: <path-to>/scripts/push-tier-a-crl.sh`.

### Admin.html WiFi panel — built 2026-09-08, needs a one-time manual step
Implements the browser-based WiFi setup sketched in
`docs/cross-platform-deployment-discussion.md` §5 ("Zero-config WiFi setup from the
admin UI"): scan/connect from `admin.html` instead of SSH + `nmcli`/`raspi-config` by
hand. Same sudo-script pattern as the CRL renewal above, one instance of an existing
architecture, not a new one — `scripts/configure-wifi.sh` (new) takes `scan <country>`
or `connect <country> <ssid>` (password read from stdin, never argv, so it never
appears in `services/wifiConfig.js`'s own `execFileSync` argv or this script's process
listing — `nmcli` itself still receives it as an argument, but only root, already
running this whole chain, ever sees that). Sets the WiFi regulatory country via
`raspi-config nonint do_wifi_country` first (also clears the `rfkill` soft-block every
fresh Pi ships with), then defers to `nmcli`. `services/wifiConfig.js` wraps the
`execFileSync('sudo', [...])` call and parses `nmcli`'s terse scan output (dedup by
SSID, strongest signal wins, `--` security treated as open). `GET /api/wifi/scan`,
`POST /api/wifi/connect` (`routes/wifi.js`, whole router admin-gated at the `server.js`
mount, same shape as `/api/users`) translate a few common `nmcli` failure strings into
plain language (wrong password, network not found) rather than surfacing raw stderr,
per the design doc's UX principle. New card on `admin.html`: country dropdown (full
ISO 3166-1 alpha-2 list, `public/js/wifi-countries.js` — unrelated to the app's own
NOC/IOC-code data, a different system), Scan button + clickable results list, SSID/
password fields, Connect button. **Requires a one-time sudoers grant**
(`<app-user> ALL=(root) NOPASSWD: <path-to>/scripts/configure-wifi.sh`) — without it
the button surfaces sudo's own "a password is required" rather than doing anything.
**Not yet tested end to end** — built and syntax-checked in the dev environment, no
passwordless sudo or real WiFi radio available there; needs the sudoers grant installed
and a real scan/connect click-through on `openpiste` to confirm.

### Kiosk waiting-room displays — complete, 2026-07-27
`public/kiosk-fencers.html` (per-competition fencer schedule) and
`public/kiosk-officials.html` (cross-competition officiating schedule), full-screen
auto-scrolling displays for a spectator monitor, linked from `admin.html`.

---

## What is NOT yet built — priority order

The "full DE tableau" bucket (repechage/allPlacesFenced bracket generation, the OPP2
pipeline placement/repechage strip-assignment bug, the repechage bracket-completion bug,
and the narrow-screen accordion) is now **fully done and verified** as of 2026-07-02 —
see "DE phase (complete)" and "Pipeline — piste scheduling" above. Also fixed in the same
pass: `addSlot` didn't dedupe `team_match_id` the way it already did for `pool_id`,
so reassigning a team match to a new strip left a stale slot on the old one — both
strips would then offer the same next relay (relays have no per-relay strip column to
partition on, unlike pool bouts). Fixed by mirroring the pool dedup guard.

### 1. Run a full tournament locally (no cloud needed)
- Direct competition import — federation/FIE start lists without touching the local people DB
  - Engarde XML format now fully understood (see `docs/GP/` for reference files); move this off "out of scope"
- ~~Registration desk — review `checkin.html` for competition-day check-in completeness~~ —
  **reviewed and wired into phase creation, 2026-07-28** — see "Presence gate on first-round
  creation" under Competitions below. `checkin.html` itself (present/withdrawn toggle
  buttons, summary counts) already existed and needed no changes beyond a guidance banner.
- Card reasons — FIE t.170 text (English + French) and decision attribution (which
  official — referee/referee2/assessor — made the call) are both done; still open:
  store the spec `ts` field instead of server datetime, and the match clock value
  (from `apparatus/clock`) at card time
- Manual appendices B and C
- ~~Fencer handedness (`hand`: R/L)~~ — **stale line, corrected 2026-07-08**: the data
  field already existed (`fencers.handedness`/`competitors.handedness`, CSV + FIE XML
  import, people/fencers UI — all predate this note). What was actually missing —
  strip-side placement — is now built; see "Handedness-aware strip-side placement" below.

### 2. Scoresheets
- Pool scoresheet grid (fencer vs fencer diagonal matrix) requires each fencer's **slot position in the pool** (Engarde: `NoDansLaPoule` 1–N). Currently derivable from seeding order but not stored. If a fencer is manually moved the grid breaks. Add `pool_slot` to the pool-fencer join table via migration.
- Cards are annotation/audit data only — Engarde does not include them in the results XML export. Keep card records separate from the authoritative bout result.
- Per-bout scheduled time: Engarde assigns `Heure` per individual DE bout (across strips). Atlas schedules at slot (round) level. Deriving per-bout times from slot data is sufficient for now.

### 3. Architecture / code hygiene
**Full dated forensics for this whole item moved to `docs/implementation-log.md` on
2026-08-03** — read it for root causes, verification steps, and the discussion that led
to the mechanical-checks approach.

**2026-07-28 architecture review — fully complete, every finding fixed.** Summary: one
live correctness bug (`_combinedSeeding` duplicated and drifted between
`services/phases.js` and `services/formats.js`, reopening a presence-gate bug — fixed),
referee double-booking conflict detection made server-enforced (was client-only — fixed,
migration 031), DE partition-range server-side validation added, the project's own
"prepared statements must be module-level" rule retrofitted across all 25 `services/`
files (2 real pre-existing bugs found in the process — a `co.fencer_id` column that
never existed, one of them on the live OPP2 team-relay hot path), the 4 `routes/*.js`
files calling `db.prepare()` directly moved into services (surfacing a missing-
transaction gap, now fixed), and three god-files split by extraction:
`services/phases.js` → `poolPhases.js`/`dePhases.js`/`phases.js` (orchestrator);
`services/pipeline.js` → `pipelineSlots.js`/`pipelineNav.js`/`pipelineRosters.js` +
`lib/deSlotMath.js`; `public/opp2.html` → six Alpine mixin files under `public/js/`.

**`scripts/check-architecture.sh`** (+ `scripts/check-circular-requires.js`) now scripts
every mechanically-checkable KPI — file size, prepared-statement hoisting, raw SQL
confined to `services/`, no `ALTER TABLE` outside migrations, `'use strict'`, duplicate
function names, circular requires/layering — and reports **0 hard-rule failures
codebase-wide**. Run it before committing any change under `services/`, `routes/`,
`lib/`, `public/*.html`, or `public/js/*.js`. `docs/architecture-kpis.md` has the full
KPI reference, including judgment-based checks (domain cohesion, transaction
correctness, documentation currency) reserved for periodic explicit review rather than
every commit.

### 4. Security
- Authentication: fully wired — session-based PIN login, roles: `admin` / `director` / `assistant` / `referee`
- **Logging in only over HTTPS** (`docs/login-https-design.md`, 2026-12-30): over plain http there is
  no session at all, `/login.html` leads to `/secure-login.html`, and only the open pages work.
  Exceptions: the machine itself (localhost), and an installation without a certificate, where the
  login page warns. `middleware/auth.js` (`isPrivate`, `isSafe`), `middleware/sessions.js` (two
  cookies; `__Host-atlas` on https). Wrong PINs are limited in `lib/loginLimiter.js`. A page that
  connects to the broker needs `wss://…:9002` on https: a browser blocks `ws://` there
- **Everything needs a login unless it is explicitly open, also reading** (`docs/login-required-design.md`,
  2026-12-30). `middleware/access.js` has the open pages and what an `assistant` may use; a new page or route
  is a director's by itself. Mutations are limited further per route (`writeOnly(role)` in `server.js`).
  Open pages get their data only from `/api/public/` (`services/publicView.js`, field by field, never a date
  of birth, only GET) and never load `/js/session-end.js`; every closed page does. `scripts/check-access.js`
  tries every address with every role, and runs in `check-architecture.sh`
- `watch-scoresheet.html` (until 2026-12-30 `scoresheet.html`) only shows. Card reasons are recorded on the paired
  e-scoresheet: a browser page has no certificate, so the broker drops what it sends without telling it
- OPP2/MQTT config and user management require `admin`; phase/bout scoring requires `director`
- Install creates an `admin` account with a one-time PIN, forced change on first login —
  enforced server-side (`middleware/auth.js`'s `requirePinChange`, added 2026-09-03),
  not just a client-side redirect on the login page, which a stale session cookie from
  an earlier login could otherwise skip entirely
- `scripts/reset_admin_pin.js` resets a lost admin PIN

### 5. OPP2 cloud bridge
Built 2026-09-25 (spec §31 reworked the same day — needs its upstream PR merged):
`scripts/configure-cloud-bridge.sh` + `scripts/cloud-bridge.example.json` write a
static native Mosquitto bridge (`/etc/mosquitto/conf.d/openpiste-cloud-bridge.conf`)
with the **tournament-level** cloud prefix
`openpiste/{NOC}/{yyyy}/{mm}/{dd}/{tournament_id}/…`. Competition is deliberately
**not** a topic segment: pistes move between competitions during the day, which a
static bridge can't follow, so the competition travels as data — the `competition`
field of `software/record` (mandatory, retained) and `software/match`, holding the
competition's `code` (migration 047, editable on `competition-detail.html`, unique per
tournament). Relays `openpiste/+/{role}/#` per publisher role, never `openpiste/+/+/+`
(would relay `openpiste/_system/…`, §31.6 MUST NOT). Collision check = the retained §31.5
tournament identity message, not a separate registry. Tested against disposable
local brokers only — not yet against the real `mqtt.openpiste.org` (TLS) or the real
sudo/systemctl path. Still open: generating the identity's competition list from
Atlas instead of the config file (§31.6 Option B). **Auth is a placeholder:** one
shared `bridge` username/password with `readwrite openpiste/#` on the cloud broker —
see `docs/cloud-bridge-auth-discussion.md` (recommended direction: per-tournament,
short-lived client certificates scoped by a `%u` ACL pattern).

### Out of scope for MVP
| Feature | Notes |
|---|---|
| Cyrano scoring machine | Lower priority than cloud bridge |

---

## Key files

| Path | Purpose |
|---|---|
| `server.js` | Entry point, route mounting, migration runner, OPP2 auto-connect |
| `middleware/auth.js` | Role gate (`require(role)`) + `requirePinChange` (server-side forced-PIN-change enforcement, re-checked fresh from the DB every request) |
| `db/migrator.js` | Runs pending `.sql` files on start |
| `db/migrations/` | Numbered schema migrations (001–051) |
| `rules/` | JSON rule documents (pool-standard, de-standard, …) — see `docs/format-authoring-guide.md` for the full field reference |
| `formats/` | Format shape files + `catalog.json` — see `docs/format-authoring-guide.md` |
| `docs/format-authoring-guide.md` | Complete authoring reference: rule files → format shapes → catalog entries, with a worked end-to-end example |
| `lib/poolFormation.js` | FIE pool seeding + calcPoolOptions |
| `lib/boutOrder.js` | FIE official bout order tables |
| `lib/poolFlights.js` | Pure flight planner: largest first, slack spreading, referee-driven rearrangement |
| `lib/refereeMatching.js` | Pure one-group referee assignment + Hall/König shortfall certificates |
| `lib/deFormation.js` | FIE DE tableau seeding (buildSeedPositions, buildDE) |
| `lib/opp2Client.js` | OPP2 MQTT client singleton |
| `lib/authenticatorLink.js` | Atlas's only way to the authenticator, embedded or over its local socket |
| `scripts/install-authenticator-service.sh` | Makes the authenticator its own service (calls the package's `scripts/install.sh`); `--update`, `--revert` |
| `scripts/authenticator-missing.sh` | Whether this machine should have that service and hasn't; `--explain` for `install.sh` and `update.sh` |
| `openpiste-authenticator`: `scripts/authenticator-ctl.sh` | `sudo openpiste-authenticator acl\|crl\|update\|issue-cms\|server-cert\|status` |
| `lib/opp2Composer.js` | Builds/publishes OPP2 messages (fencers, match, score, record) |
| `services/phases.js` | Orchestrator: findById/findByCompetition, close/simulate/reopen/delete (mixed pool+DE logic), re-exports the two files below |
| `services/poolPhases.js` | Pool-specific: calcOptions, create, calculateRankings |
| `services/dePhases.js` | DE-specific: getDeOptions, createDE |
| `services/bouts.js` | Score entry, undo, advanceDEWinner |
| `services/poolFlights.js` | Stored flights: status/propose/save/lock |
| `services/poolRefereeAssignment.js` | Per-flight referee auto-assign, safe to re-run on the day |
| `services/results.js` | Final competition results combining DE + pool |
| `services/fieExport.js` | FIE XML results export (individual + team, v3.3) — see "FIE XML results export" above; stage writers in `services/fieExportPhases.js` / `services/fieExportTeams.js` |
| `services/deLayout.js` | Builds de.html's main/repechage/placement sections incl. stripSlot (bracket, de_round, tableau, partition) for each round; `placementGroupBoutIds` resolves a placement pipeline slot to bout IDs |
| `services/pipeline.js` | Orchestrator: re-exports pipelineSlots/pipelineNav/pipelineRosters as one `Pipeline` API |
| `services/pipelineSlots.js` | Slot CRUD, officiating roster, referee double-booking enforcement |
| `services/pipelineNav.js` | Live OPP2 hot path: activeSlot/markActive/markDone, pendingBoutCount, nextBout/prevBout, relay resolution |
| `services/pipelineRosters.js` | competitorsForSlot/fencersForCompetition (kiosk waiting-room displays) |
| `lib/deSlotMath.js` | Pure DE tableau/partition/de_round math shared by the three pipeline files above |
| `public/opp2.html` | Pipeline builder page shell — six `<script src>` mixins below + `mergeMixins()`/`app()` |
| `public/js/opp2-core.js` | opp2.html Alpine mixin: strip-list state/lifecycle, DE partition math, shared low-level helpers |
| `public/js/opp2-add-slot.js` | opp2.html Alpine mixin: single-slot add form (pool/DE/team_match), multi-strip distribution |
| `public/js/opp2-conflict.js` | opp2.html Alpine mixin: referee assignment, double-booking conflict detection/resolution |
| `public/js/opp2-schedule-ops.js` | opp2.html Alpine mixin: move/drag/reorder/delete slots + schedule recascade |
| `public/js/opp2-bulk-assign.js` | opp2.html Alpine mixin: bulk-assign modal + undo |
| `public/js/opp2-referee-schedule.js` | opp2.html Alpine mixin: by-referee Gantt view |
| `public/js/opp2-flight-delays.js` | opp2.html Alpine mixin: move/swap suggestions when a late pool blocks a flight |
| `services/settings.js` | Key/value settings (broker URL, enabled flag) |
| `services/cards.js` | The list of cards per bout, see "Cards" |
| `lib/pisteCards.js` | Follows which cards the scoring device shows |
| `lib/cardReasons.js` | Reasons an operator can choose, from the e-scoresheet's list |
| `scripts/check-cards.js` | Checks the list of cards; runs in `check-architecture.sh` |
| `public/opp2.html` | Pipeline builder, live piste status, piste + referee Gantt charts |
| `public/referee-schedule.html` | By-piste / by-referee schedule views |
| `docs/pi-image-quickstart.md` | Pi-image first-boot automation runbook — flash → boot → fully provisioned app/broker/NTP/Tier A stack, plus known-hardware-quirk troubleshooting |
| `scripts/atlas-firstboot.sh` | Template first-boot provisioning script; written onto a freshly-flashed, not-yet-booted Pi by `prepare-pi-firstboot.sh`, runs once via systemd on first real boot |
| `scripts/prepare-pi-firstboot.sh` | Runs on the preparer's own machine — writes + offline-enables `atlas-firstboot.sh`'s systemd unit on a mounted, not-yet-booted Pi filesystem |
| `scripts/check-architecture.sh` | Mechanical architecture/code-quality checks — run before committing any change under `services/`, `routes/`, `lib/`, `public/*.html`, or `public/js/*.js`. See `docs/architecture-kpis.md` |
| `docs/architecture-kpis.md` | Full architecture/code-quality KPI reference — mechanical (scripted) + judgment-based (periodic review) |
| `docs/schedule-planner-algorithm.md` | Full reference for the schedule-planner solver — piste eligibility, the min/max opportunistic-widening range, the fencer-rest minGap formula, referee cap, warnings |
| `services/schedulePlanSolver.js` | The schedule planner's greedy list-scheduling solver — see the doc above |

---

## Development

```bash
node server.js          # HTTP on port 3001 (PORT), HTTPS on 3443 (HTTPS_PORT)
# or
pm2 start server.js --name atlas
```

DB file: `data/atlas.db` (gitignored). Created by `install.sh` or on first start.

Test data: 37 U17 male foil fencers across 6 Belgian clubs (seeded by national ranking).
