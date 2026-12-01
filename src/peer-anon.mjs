// Anonymize other teams' rollup ids in network-board evidence (submission hygiene): the board
// re-executes every based rollup on the testnet, but the repo names only our own rollups and the
// shared host we ran on. No list of other teams' names is kept anywhere: anything else is a leak.

const isOurs = (id) => /^bergwacht-[a-z0-9-]+$/.test(id) || id === "setoff-1";
const isAnon = (id) => /^net-\d+$/.test(id);

/** Rewrite every rollup id that is not ours (or the shared host) to net-01, net-02, … in order. */
export function anonymizeBoardRows(rows) {
  let k = 0;
  return (rows ?? []).map((row) => {
    const id = row.rollup ?? row.id ?? row.rollupId;
    if (!id || isOurs(id) || isAnon(id)) return row;
    k += 1;
    const anon = `net-${String(k).padStart(2, "0")}`;
    const next = { ...row, rollup: anon }; // never add a note: the dashboard reads a note as "skipped"
    if (next.id) next.id = anon;
    if (next.rollupId) next.rollupId = anon;
    return next;
  });
}

/** Rows whose rollup id is neither ours, the shared host, nor anonymized. */
export function boardBrandHits(rows) {
  return (rows ?? []).filter((r) => {
    const id = r.rollup ?? r.id ?? r.rollupId;
    return id && !isOurs(id) && !isAnon(id);
  });
}
