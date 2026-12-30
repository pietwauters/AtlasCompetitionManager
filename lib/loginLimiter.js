'use strict';
// Slows down guessing: after `limit` failures of one key within ten minutes, one more try a
// minute. In memory: a restart forgets it.
const WINDOW_MS = 10 * 60 * 1000;
const WAIT_MS = 60 * 1000;
const PRUNE_SIZE = 1000;

// now: not the wall clock, which can jump on a machine without RTC
module.exports = function loginLimiter(limit, now = () => performance.now()) {
  const failures = new Map(); // key → times

  function recent(key) {
    const times = (failures.get(key) || []).filter((t) => t > now() - WINDOW_MS);
    if (times.length) failures.set(key, times); else failures.delete(key);
    return times;
  }

  return {
    // Seconds until the next try; 0: go ahead
    wait(key) {
      const times = recent(key);
      return times.length < limit ? 0 : Math.max(0, Math.ceil((times.at(-1) + WAIT_MS - now()) / 1000));
    },
    fail(key) {
      if (failures.size >= PRUNE_SIZE) for (const k of [...failures.keys()]) recent(k);
      failures.set(key, [...recent(key), now()]);
    },
    clear(key) { failures.delete(key); },
  };
};
