// Offline availability analysis over watchtower poll records (events.jsonl, kind "poll").
// A record is {t, observedHead, consumed, ok}: t in ms, observedHead = the chain's consumed inbox
// sequence, consumed = the sequence our verified replay reached, ok = the poll succeeded.
// Each interval between two consecutive polls is classified by the later poll:
//   down     silence longer than maxGapMs (process not running)
//   outage   a poll at either end failed (RPC unreachable)
//   stale    polls ok but our verified head is behind the chain's: stale replay, not a quiet inbox
//   healthy  poll ok and we are caught up (quiet = the chain head also did not move)
// Pure: posts nothing, reads nothing.

/** @param {{t:number, observedHead:number, consumed:number, ok:boolean}[]} polls @param {{maxGapMs:number}} o */
export function analyze(polls, { maxGapMs }) {
  const rs = [...polls].sort((a, b) => a.t - b.t);
  const out = { polls: rs.length, spanMs: 0, healthyMs: 0, quietMs: 0, staleMs: 0, outageMs: 0, downMs: 0,
    availability: null, longestGapMs: 0, incidents: [], recoveriesMs: [] };
  if (!rs.length) return out;
  let open = null;
  for (let i = 1; i < rs.length; i++) {
    const a = rs[i - 1], b = rs[i], dt = b.t - a.t;
    const stale = (r) => r.ok && r.consumed < r.observedHead;
    const kind = dt > maxGapMs ? "down" : !a.ok || !b.ok ? "outage" : stale(a) || stale(b) ? "stale" : "healthy";
    out.spanMs += dt;
    if (kind === "healthy") {
      out.healthyMs += dt;
      if (a.ok && a.observedHead === b.observedHead && b.consumed === a.consumed) out.quietMs += dt;
      continue;
    }
    out[`${kind}Ms`] += dt;
    if (!open) open = { kind, from: a.t, to: b.t, durationMs: 0, recovered: false };
    else if (open.kind !== kind) open.kind = "mixed";
    open.to = b.t;
    if (b.ok && b.consumed >= b.observedHead) { open.recovered = true; open.durationMs = open.to - open.from; close(out, open); open = null; }
  }
  if (open) { open.durationMs = open.to - open.from; close(out, open); }
  out.availability = out.spanMs ? out.healthyMs / out.spanMs : null;
  return out;
}

function close(out, inc) {
  out.incidents.push(inc);
  out.longestGapMs = Math.max(out.longestGapMs, inc.durationMs);
  if (inc.recovered) out.recoveriesMs.push(inc.durationMs);
}

/** Poll records from events.jsonl text (lines of JSON; other kinds and bad lines ignored). */
export function pollsFromLog(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e.kind === "poll") out.push({ t: Date.parse(e.t), observedHead: e.observedHead, consumed: e.consumed, ok: e.ok });
    } catch { /* skip */ }
  }
  return out;
}
