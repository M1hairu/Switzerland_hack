// Two RPC snapshots of the same batches. Each source is trusted for the bytes it
// returned; a challenge needs both views to name the same indexes with the same
// root and status. This module only compares those views. It does not dial out.

/**
 * @param {{ index: number|string, stateRoot: string, status: string }[]} left
 * @param {{ index: number|string, stateRoot: string, status: string }[]} right
 * @returns {"ok"|"hold"}
 */
export function compare(left, right) {
  const a = byIndex(left);
  const b = byIndex(right);
  if (a === null || b === null) return "hold";
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const index of keys) {
    const l = a.get(index);
    const r = b.get(index);
    if (l === undefined || r === undefined) return "hold";
    if (l.stateRoot !== r.stateRoot || l.status !== r.status) return "hold";
  }
  return "ok";
}

/**
 * Index → { stateRoot, status }. null when one snapshot disagrees with itself.
 * @param {{ index: number|string, stateRoot: string, status: string }[]} rows
 * @returns {Map<string, { stateRoot: string, status: string }>|null}
 */
function byIndex(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = String(row.index);
    const view = { stateRoot: row.stateRoot, status: row.status };
    const prev = map.get(key);
    if (prev !== undefined && (prev.stateRoot !== view.stateRoot || prev.status !== view.status)) {
      return null;
    }
    if (prev === undefined) map.set(key, view);
  }
  return map;
}
