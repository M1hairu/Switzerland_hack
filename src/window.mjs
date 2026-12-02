// Challenge window in block heights. Open strictly before the close height, closed on it.
// Settlement and the watchtower share this comparison so "one block left" and "exactly closed"
// cannot drift. Heights are chain block heights as bigint. No chain import: callers pass numbers.

/**
 * @param {{ submittedHeight: bigint, nowHeight: bigint, windowBlocks: bigint }} p
 * @returns {boolean} true iff nowHeight < submittedHeight + windowBlocks
 */
export function challengeOpen({ submittedHeight, nowHeight, windowBlocks }) {
  for (const [name, v] of [["submittedHeight", submittedHeight], ["nowHeight", nowHeight], ["windowBlocks", windowBlocks]]) {
    if (typeof v !== "bigint") throw new TypeError(`${name} must be a bigint`);
  }
  if (windowBlocks <= 0n) throw new Error("windowBlocks must be positive");
  return nowHeight < submittedHeight + windowBlocks;
}
