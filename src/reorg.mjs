// A chain reorg moves the tip down. Verdicts recorded above the new tip
// were on a height that no longer exists, so they must not stay.

/**
 * @param {{ height: number }[]} verdicts
 * @param {number} newTip
 * @returns {{ kept: { height: number }[], dropped: { height: number }[] }}
 */
export function rewind(verdicts, newTip) {
  const kept = [];
  const dropped = [];
  for (const row of verdicts) {
    if (row.height <= newTip) kept.push(row);
    else dropped.push(row);
  }
  return { kept, dropped };
}
