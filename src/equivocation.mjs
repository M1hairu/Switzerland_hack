// Two anchors for one batch index that name different state roots.
// The chain's batch list can hide one of them; the caller passes every anchor it saw.
// A second copy of the same anchor (same index, height and root) is not a split.

/**
 * @param {{ index: number, height: number, stateRoot: string }[]} anchors
 * @returns {{ index: number, heights: number[], stateRoots: string[] }[]}
 *   one entry per index whose distinct state roots number more than one.
 *   `heights` keeps every distinct anchor, in the order observed.
 */
export function equivocations(anchors) {
  /** @type {Map<number, { height: number, stateRoot: string }[]>} */
  const byIndex = new Map();
  for (const a of anchors) {
    const row = { height: a.height, stateRoot: a.stateRoot };
    const seen = byIndex.get(a.index);
    if (!seen) {
      byIndex.set(a.index, [row]);
      continue;
    }
    if (seen.some((x) => x.height === a.height && x.stateRoot === a.stateRoot)) continue;
    seen.push(row);
  }
  const out = [];
  for (const [index, rows] of byIndex) {
    const stateRoots = [];
    for (const row of rows) {
      if (!stateRoots.includes(row.stateRoot)) stateRoots.push(row.stateRoot);
    }
    if (stateRoots.length <= 1) continue;
    out.push({ index, heights: rows.map((r) => r.height), stateRoots });
  }
  return out;
}
