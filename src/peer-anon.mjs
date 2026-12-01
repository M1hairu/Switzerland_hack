// Anonymize peer rollup ids in network-board evidence (submission hygiene).

const KEEP = new Set(["setoff-1"]);

/** Rewrite non-kept rollup ids to net-01, net-02, … */
export function anonymizeBoardRows(rows) {
  let k = 0;
  return (rows ?? []).map((row) => {
    const id = row.rollup ?? row.id ?? row.rollupId;
    if (!id || KEEP.has(id) || /^net-\d+$/.test(id)) return row;
    k += 1;
    const anon = `net-${String(k).padStart(2, "0")}`;
    const next = { ...row, rollup: anon, note: row.note || "peer rollup on diana (id anonymized)" };
    if (next.id) next.id = anon;
    if (next.rollupId) next.rollupId = anon;
    return next;
  });
}

/** Fail if brand-like tokens slipped into a board file. */
export function boardBrandHits(rows) {
  const re = /vigil|veil|wicket|hush|augury|cloister|sdiqt|skyproof|lazarus|pharma|helvetia|calledit|exit-kit/i;
  return (rows ?? []).filter((r) => re.test(r.rollup ?? "") || re.test(r.note ?? ""));
}
