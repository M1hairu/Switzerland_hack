// LP non-payment claim when a fast-exit receipt is missing or names another withdrawal.
// The claim is evidence for the user, not on-chain enforcement.
// The T15 residual update is deferred until #83 merges.

/**
 * @param {object} p
 * @param {number|bigint} p.withdrawalSeq
 * @param {string} p.user
 * @param {string} p.lp
 * @param {bigint|number} p.amountUqor
 * @param {number|bigint} p.agreedAtHeight
 * @param {number|bigint} p.nowHeight
 * @param {number|bigint} p.deadlineBlocks
 * @param {{ amountUqor: bigint|number, user: string, withdrawalSeq: number|bigint } | null} p.receipt
 * @returns {{ claim: false } | { claim: true, reason: string }}
 */
export function claim({ withdrawalSeq, user, lp, amountUqor, agreedAtHeight, nowHeight, deadlineBlocks, receipt }) {
  // No claim while nowHeight is strictly below agreedAtHeight + deadlineBlocks.
  if (BigInt(nowHeight) < BigInt(agreedAtHeight) + BigInt(deadlineBlocks)) return { claim: false };
  if (receipt == null) {
    return { claim: true, reason: `receipt missing after deadline from ${lp}` };
  }
  if (BigInt(receipt.withdrawalSeq) !== BigInt(withdrawalSeq)) {
    return { claim: true, reason: `receipt names a different seq than ${withdrawalSeq}` };
  }
  if (BigInt(receipt.amountUqor) === BigInt(amountUqor) && receipt.user === user) return { claim: false };
  return { claim: true, reason: `receipt from ${lp} does not match amount and user` };
}
