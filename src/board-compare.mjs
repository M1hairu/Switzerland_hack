// Compare a committed network-board snapshot with a live board run. Pure: no network, no files.
// Rows are matched by idHash = sha256(rollupId) (hex, computed by the CLI), so the snapshot can withhold the real ids.

/** Re-executed with at least one batch: the only rows that can count as verified. */
const hasBatches = (r) => !r.note && (r.batches ?? 0) > 0;

function classify(s, l) {
  if (!!s.note !== !!l.note || s.note !== l.note) return { kind: "differ", why: "state changed (skipped/pruned vs re-executed)" };
  if (s.note) return { kind: "same" };
  const sb = s.batches ?? 0, lb = l.batches ?? 0;
  const sf = s.fraud ?? 0, lf = l.fraud ?? 0;
  if (lf > sf) return { kind: "differ", why: `fraud ${sf} -> ${lf}` };
  if (lb < sb || (l.verified ?? 0) < (s.verified ?? 0)) return { kind: "differ", why: `batches ${sb} -> ${lb}, verified ${s.verified ?? 0} -> ${l.verified ?? 0}` };
  if (s.stateRoot && l.stateRoot && s.rootBatch === l.rootBatch && s.stateRoot !== l.stateRoot) return { kind: "differ", why: `root differs at batch ${s.rootBatch}` };
  if (lb > sb || (l.verified ?? 0) > (s.verified ?? 0)) return { kind: "advanced", why: `batches ${sb} -> ${lb}` };
  return { kind: "same" };
}

export function compareBoard(snapshot, live) {
  const sRows = snapshot?.rows ?? [], lRows = live?.rows ?? [];
  const lBy = new Map(lRows.filter((r) => r.idHash).map((r) => [r.idHash, r]));
  const sHashes = new Set(sRows.filter((r) => r.idHash).map((r) => r.idHash));
  const out = { total: sRows.length, matched: 0, advanced: [], differ: [], missingLive: [], missingSnapshot: [], verifiedRows: 0, noBatches: 0, snapshotHasHashes: sHashes.size > 0 };
  for (const s of sRows) {
    const l = s.idHash ? lBy.get(s.idHash) : undefined;
    if (!l) { out.missingLive.push(s.rollup ?? null); continue; }
    out.matched++;
    if (!s.note && !l.note && !hasBatches(l)) out.noBatches++;
    else if (hasBatches(l) && (l.fraud ?? 0) === 0) out.verifiedRows++;
    const c = classify(s, l);
    if (c.kind === "advanced") out.advanced.push({ rollup: s.rollup, why: c.why });
    else if (c.kind === "differ") out.differ.push({ rollup: s.rollup, why: c.why });
  }
  for (const l of lRows) if (!l.idHash || !sHashes.has(l.idHash)) out.missingSnapshot.push(l.rollup ?? null);
  out.ok = out.matched === out.total && out.differ.length === 0 && out.missingLive.length === 0 && out.total > 0;
  return out;
}

export function formatCompare(r) {
  const lines = [];
  if (!r.snapshotHasHashes) lines.push("snapshot has no idHash on its rows: nothing can be matched; regenerate it with `bergwacht board`");
  lines.push(`${r.matched}/${r.total} rows matched, ${r.advanced.length} advanced, ${r.differ.length} roots differ, ${r.missingSnapshot.length} new`);
  for (const d of r.differ) lines.push(`  differs   ${d.rollup}: ${d.why}`);
  for (const a of r.advanced) lines.push(`  advanced  ${a.rollup}: ${a.why}`);
  if (r.missingLive.length) lines.push(`  missing in live: ${r.missingLive.join(", ")}`);
  if (r.missingSnapshot.length) lines.push(`  new: ${r.missingSnapshot.length} live row(s) not in the snapshot (not a failure)`);
  lines.push(`  ${r.verifiedRows} rows verified with batches; ${r.noBatches} with 0 batches (nothing to verify)`);
  return lines.join("\n");
}

/** The chain's own stateRoot for batch `index` (lowercase hex), so anyone can check it against REST. */
export function boardRoot(batches, index) {
  const b = index === undefined ? undefined : (batches ?? []).find((x) => x.batchIndex === index);
  return b?.stateRoot ? { rootBatch: index, stateRoot: String(b.stateRoot).toLowerCase() } : {};
}

/** Plain status text for one board row (the CLI colours it). */
export function boardStatus(row) {
  if (row.note) return row.note;
  if (row.fraud) return `${row.fraud} FRAUD`;
  if (!row.batches) return "0 batches: nothing to verify";
  return `${row.verified} batches re-executed, all roots match`;
}

/** Scan independent rollups with a bounded number of workers, preserving listing order. */
export async function scanBoardRows(rollups, jobs, scan) {
  const rows = new Array(rollups.length);
  let next = 0;
  async function worker() {
    while (next < rollups.length) {
      const index = next++;
      rows[index] = await scan(rollups[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, rollups.length) }, worker));
  return rows;
}
