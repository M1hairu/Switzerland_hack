// Block deadline for a fast-exit quote from quoteFastExit.
// quoteFastExit itself has no expiry. A caller should stop honoring quoteFastExit
// once quoteFresh is false: the quote is live only while nowHeight < quotedAt + ttlBlocks.

/**
 * @param {object} p
 * @param {bigint} p.quotedAt height of the quote
 * @param {bigint} p.nowHeight current chain height
 * @param {bigint} p.ttlBlocks positive lifetime in blocks
 * @returns {boolean} true while nowHeight < quotedAt + ttlBlocks
 */
export function quoteFresh({ quotedAt, nowHeight, ttlBlocks }) {
  if (typeof quotedAt !== "bigint" || typeof nowHeight !== "bigint" || typeof ttlBlocks !== "bigint") {
    throw new Error("quotedAt, nowHeight and ttlBlocks must be bigint");
  }
  if (ttlBlocks <= 0n) throw new Error("ttlBlocks must be a positive bigint");
  return nowHeight < quotedAt + ttlBlocks;
}
