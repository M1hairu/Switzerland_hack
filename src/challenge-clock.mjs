// Challenge timing: detect → sign → broadcast latency for the jury "upheld in ~Ns" line.

/**
 * @param {object} [p]
 * @param {() => number} [p.now]
 */
export function createChallengeClock({ now = Date.now } = {}) {
  /** @type {Map<string, { detectedAt: number, broadcastAt?: number, includedAt?: number, msDetectToBroadcast?: number, msDetectToInclude?: number, lie?: string }>} */
  const rows = new Map();

  function lastStored(row) {
    let last = row.detectedAt;
    if (row.broadcastAt != null && row.broadcastAt > last) last = row.broadcastAt;
    if (row.includedAt != null && row.includedAt > last) last = row.includedAt;
    return last;
  }

  function detected(key, { lie = "stateRoot" } = {}) {
    const t = now();
    const existing = rows.get(key);
    if (existing && t < lastStored(existing)) return existing.detectedAt;
    rows.set(key, { detectedAt: t, lie });
    return t;
  }

  function broadcast(key) {
    const r = rows.get(key);
    if (!r) return;
    const t = now();
    if (t < lastStored(r)) return;
    r.broadcastAt = t;
    r.msDetectToBroadcast = r.broadcastAt - r.detectedAt;
  }

  function included(key) {
    const r = rows.get(key);
    if (!r) return;
    const t = now();
    if (t < lastStored(r)) return;
    r.includedAt = t;
    r.msDetectToInclude = r.includedAt - r.detectedAt;
  }

  function summary() {
    const list = [...rows.entries()].map(([key, r]) => ({ key, ...r }));
    const times = list.map((r) => r.msDetectToInclude).filter((x) => x != null).sort((a, b) => a - b);
    const median = times.length ? times[Math.floor(times.length / 2)] : null;
    return { count: list.length, medianMsToInclude: median, rows: list };
  }

  return { detected, broadcast, included, summary, rows };
}

/** Two lie shapes for forged-batch drills (operator cheat modes). */
export const LIE_SHAPES = {
  stateRoot: "flip last byte of state root",
  withdrawalsRoot: "honest state root, forged withdrawals root (when supported by submit path)",
};
