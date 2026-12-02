// Escape hatch: when the operator stops batching, the watchtower batches instead.
//
// On a based qledger-v1 rollup users post straight to the inbox on QoreChain, and submitter bonds
// are per account: any account that bonds may submit the next batch (shown live on bergwacht-1,
// see THREAT_MODEL T18). So a stalled operator cannot freeze funds: after `stallBlocks` with posts
// waiting, the watchtower bonds itself and submits the batch its own replay computed. Like any
// batch, it can be challenged for a whole window, so taking over grants no extra power.

/**
 * @param {{ head: number, consumed: number, oldestPendingHeight?: number, tipHeight: number,
 *           stallBlocks: number, unresolvedFraud: boolean }} s
 *   head: last inbox sequence; consumed: highest inboxEnd of the batches still standing;
 *   oldestPendingHeight: block of post #consumed+1; unresolvedFraud: a batch our replay proved
 *   wrong has not been rejected yet (its range blocks the inbox until it is).
 * @returns {{ takeOver: boolean, reason: string }}
 */
export function takeOverDecision({ head, consumed, oldestPendingHeight, tipHeight, stallBlocks, unresolvedFraud }) {
  if (head <= consumed) return { takeOver: false, reason: "nothing pending" };
  if (unresolvedFraud) return { takeOver: false, reason: "a wrong batch is still standing: challenge first" };
  if (oldestPendingHeight === undefined) return { takeOver: false, reason: "pending posts not indexed yet" };
  const waited = tipHeight - oldestPendingHeight;
  if (waited < stallBlocks) return { takeOver: false, reason: `operator has ${stallBlocks - waited} more blocks` };
  return { takeOver: true, reason: `posts #${consumed + 1}..#${head} unbatched for ${waited} blocks (limit ${stallBlocks})` };
}

/** Is a batch our replay proved wrong still standing in the chain's current listing? */
export function standingFraud(batches, verdicts, keyOf) {
  return batches.some((b) => !/REJECT/i.test(String(b.status)) && verdicts.get(keyOf(b))?.valid === false);
}

/** Verify that the plan still starts at the same consumed inbox position. */
export function takeOverPlanMatches(before, after, plan) {
  return before.consumedSequence === after.consumedSequence
    && before.consumedAcc === after.consumedAcc
    && BigInt(plan.input.inboxEnd) - BigInt(plan.entries.length) === BigInt(before.consumedSequence);
}
