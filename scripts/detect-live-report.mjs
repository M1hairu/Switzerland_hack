#!/usr/bin/env node
// Turn timestamped observer logs into live-latency rows. Usage:
//   node scripts/detect-live-report.mjs <observer.log> [...]
// Each log line is "<ISO time> <observer output>", produced by
//   BERGWACHT_DIR=$(mktemp -d) BERGWACHT_ROLLUP=bergwacht-1 node bin/bergwacht.mjs watch --observe --subscribe 2>&1 | while IFS= read -r l; do echo "$(date -u +%FT%T.%3NZ) $l"; done
// LIVE rows = a batch_submitted event seen by the observer, then its verification line. Batches
// verified without a preceding event (history on start) are CATCH-UP, reported separately.
import { readFileSync } from "node:fs";
import { rdk } from "../src/lib.mjs";

export function parseLog(text) {
  const events = new Map(); const live = []; const catchUp = [];
  let start = null; let last = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^(\S+Z) (.*)$/); if (!m) continue;
    const t = Date.parse(m[1]); const s = m[2].trim();
    if (s.startsWith("observer on")) start = t;
    let e = s.match(/^event: batch (\d+) submitted in block (\d+) \((\S+)\)/);
    if (e) { events.set(Number(e[1]), { height: Number(e[2]), tx: e[3], at: t }); continue; }
    let v = s.match(/^batch (\d+): \d+ posts re-executed, root (\S+) matches/);
    if (v) {
      const idx = Number(v[1]); const ev = events.get(idx); last = t;
      if (ev) { live.push({ batch: idx, height: ev.height, root: v[2], eventAt: ev.at, verifiedAt: t, eventToVerifyMs: t - ev.at }); events.delete(idx); }
      else catchUp.push({ batch: idx, root: v[2], verifiedAt: t });
    }
  }
  return { start, live, catchUp, catchUpMs: catchUp.length ? Math.max(...catchUp.map((c) => c.verifiedAt)) - start : null };
}

if (process.argv[1].endsWith("detect-live-report.mjs")) {
  const rows = [];
  for (const f of process.argv.slice(2)) {
    const r = parseLog(readFileSync(f, "utf8"));
    for (const l of r.live) {
      let blockTime = null;
      try {
        const j = await (await fetch(`${rdk.network.endpoints.rpc}/block?height=${l.height}`)).json();
        blockTime = Date.parse(j.result.block.header.time);
      } catch { /* leave null */ }
      l.blockToEventMs = blockTime ? l.eventAt - blockTime : null;
      l.blockToVerifyMs = blockTime ? l.verifiedAt - blockTime : null;
    }
    rows.push({ log: f, n: r.live.length, live: r.live, catchUpBatches: r.catchUp.length, catchUpMs: r.catchUpMs });
  }
  console.log(JSON.stringify(rows, null, 2));
}
