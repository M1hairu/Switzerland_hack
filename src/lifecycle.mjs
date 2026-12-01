// Where a payment is in its life: posted → in batch (challenge window open) → final → withdrawn.
//
// Pure functions over the chain's batch records, so the CLI, the dashboard and the tests agree.
// A batch with inbox range (inboxStart, inboxEnd] consumed posts inboxStart+1 .. inboxEnd.

const upper = (s) => String(s).toUpperCase();
export const isFinal = (s) => upper(s).includes("FINAL");
export const isRejected = (s) => upper(s).includes("REJECT");

/**
 * @param {{ seq: number, batches: Array<{batchIndex:number, inboxStart:number, inboxEnd:number, status:string, submittedAt:number}>,
 *           withdrawal?: number|string, withdrawn?: Set<string> }} p
 *   `withdrawal`: the withdrawal index this payment created (L2 exits only);
 *   `withdrawn`: withdrawal indices the chain has paid out (rdk_withdrawal_executed).
 * @returns {{ stage: "posted"|"in batch"|"final"|"withdrawn", batch?: number, rejected: number[] }}
 *   `rejected`: batches that carried the post and were proved wrong; the post then waits for the
 *   next batch, which re-executes it from the same inbox entry.
 */
export function paymentStage({ seq, batches, withdrawal, withdrawn = new Set() }) {
  const holding = batches.filter((b) => b.inboxStart < seq && seq <= b.inboxEnd);
  const rejected = holding.filter((b) => isRejected(b.status)).map((b) => b.batchIndex);
  // at most one: a rejected batch rolls the inbox back, so only one live batch ever holds a post
  const live = holding.find((b) => !isRejected(b.status));
  if (!live) return { stage: "posted", rejected };
  if (!isFinal(live.status)) return { stage: "in batch", batch: live.batchIndex, rejected };
  if (withdrawal !== undefined && withdrawn.has(String(withdrawal))) return { stage: "withdrawn", batch: live.batchIndex, rejected };
  return { stage: "final", batch: live.batchIndex, rejected };
}

/** Withdrawal indices of a rollup that the chain has paid out. */
export async function withdrawnIndices(rest, rollupId) {
  const out = new Set();
  for (const tx of await rest.searchTxs(`rdk_withdrawal_executed.rollup_id='${rollupId}'`, { pageLimit: 100, maxPages: 50 })) {
    for (const e of tx.events ?? []) {
      if (e.type !== "rdk_withdrawal_executed") continue;
      const a = Object.fromEntries((e.attributes ?? []).map((x) => [x.key, x.value]));
      if (a.rollup_id === rollupId && a.withdrawal_index !== undefined) out.add(String(a.withdrawal_index));
    }
  }
  return out;
}
