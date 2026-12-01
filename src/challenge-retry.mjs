// Challenge delivery with backoff: if a fraud proof broadcast is lost or unconfirmed,
// look up the hash before resending; stop when the batch leaves the challenge window.

const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
const CONFIRM_MS = 30_000;
const DONE = new Set(["included", "stopped", "expired"]);

/**
 * @param {object} p
 * @param {(batchIndex: number, proofHex: string) => Promise<{hash?: string, code?: number|null, fatal?: string, height?: number, error?: string}>} [p.send]
 * @param {(hash: string) => Promise<{code: number, height?: number}|null>} [p.lookupTx]
 * @param {() => number} [p.now]
 */
export function createChallengeTracker({ send, lookupTx, now = Date.now } = {}) {
  /** @type {Map<string, any>} */
  const incidents = new Map();

  async function deliver(i, t) {
    const c = (i.ours ??= { state: "idle", attempts: 0 });
    if (DONE.has(c.state)) return;
    if (c.hash && c.code == null && lookupTx) {
      let found;
      try { found = await lookupTx(c.hash); } catch { return; }
      if (found) Object.assign(c, { code: found.code, height: found.height });
      else if (t - c.lastAttemptAt < CONFIRM_MS) return;
      else c.hash = null;
    }
    if (c.hash && c.code === 0) { c.state = "included"; return; }
    if (i.status === "challenged") return;
    if (i.status && i.status !== "submitted") { Object.assign(c, { state: "stopped", reason: `batch is ${i.status}` }); return; }
    if (i.deadline && t >= i.deadline) { c.state = "expired"; return; }
    if (!send) return;
    if (t < (c.nextAttemptAt ?? 0)) return;
    c.attempts += 1;
    c.lastAttemptAt = t;
    c.nextAttemptAt = t + BACKOFF_MS[Math.min(c.attempts, BACKOFF_MS.length) - 1];
    let res;
    try { res = await send(i.index, i.proofHex); }
    catch (err) { res = { error: String(err?.message ?? err).slice(0, 300) }; }
    if (res.fatal) { Object.assign(c, { state: "stopped", reason: res.fatal }); return; }
    Object.assign(c, { hash: res.hash ?? null, code: res.hash ? res.code ?? null : null, height: res.height, error: res.error });
    c.state = c.hash && c.code === 0 ? "included" : c.hash && c.code == null ? "sent" : "retrying";
  }

  /**
   * @param {{ key: string, index: number, status?: string, proofHex?: string, deadline?: number }[]} open
   */
  async function tick(open) {
    const t = now();
    const seen = new Set();
    for (const row of open) {
      seen.add(row.key);
      const known = incidents.get(row.key) ?? {};
      incidents.set(row.key, { ...known, ...row, firstSeen: known.firstSeen ?? t });
    }
    for (const [key, i] of incidents) {
      if (!seen.has(key) && !i.closedAt) incidents.set(key, { ...i, status: "rejected", closedAt: t });
    }
    for (const i of incidents.values()) {
      if (!i.closedAt) await deliver(i, t);
    }
    return [...incidents.values()];
  }

  return { tick, incidents };
}
