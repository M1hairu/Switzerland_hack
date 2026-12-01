// Payment finality ladder for sealed Bergwacht instructions.
//
// A sealed payment is not "done" when it hits the inbox. Readers need a clear state:
//   determined  — bound sealed pair is on chain (atomic L1 tx + link rules); not yet in a final batch
//   settled     — covering batch is final (challenge window closed without rejection)
//   disputed    — covering batch was rejected, or a pending batch's re-execution disagreed
//   unbound     — sealed post that failed binding (reported separately by pairInstructions)
//
// Covers transfers, withdrawals and fast exits; disputed carries the watchtower verdict reason.

import { bytesToHex } from "@qorechain/rdk";
import { isFinal, isRejected } from "./watchtower.mjs";

/**
 * @param {{ pairs: { i: number, post: object, poster: string }[], unbound: { i: number, reason: string }[] }} pairing
 * @param {{ seq: number, height?: bigint|number, txHash?: string }[]} entries  inbox entries in order
 * @param {{ batchIndex: number, status: string, inboxStart: number, inboxEnd: number, submittedAt?: number }[]} batches
 * @param {Map<string, { valid?: boolean, rejected?: boolean }>|undefined} verdicts  watchtower verdicts keyed like Replayer
 */
export function paymentFinality(pairing, entries, batches, verdicts) {
  const covering = (seq) => {
    const hits = batches.filter((b) => seq > Number(b.inboxStart) && seq <= Number(b.inboxEnd));
    return hits.sort((a, b) => Number(b.submittedAt ?? 0) - Number(a.submittedAt ?? 0))[0];
  };
  const rows = [];
  for (const p of pairing.pairs) {
    const sealed = entries[p.i];
    const tx = entries[p.i + 1];
    const batch = covering(sealed.seq);
    let status = "determined";
    let reason;
    if (batch) {
      if (isRejected(batch.status)) {
        status = "disputed";
        reason = `batch ${batch.batchIndex} ${batch.status}`;
      } else if (isFinal(batch.status)) {
        status = "settled";
      } else {
        const v = verdicts?.get(`${batch.batchIndex}@${batch.submittedAt}`);
        if (v && v.valid === false) {
          status = "disputed";
          reason = `watchtower disagrees with batch ${batch.batchIndex}`;
        } else {
          status = "determined";
          reason = `batch ${batch.batchIndex} still ${batch.status}`;
        }
      }
    }
    rows.push({
      seq: sealed.seq,
      l2Seq: tx?.seq,
      poster: p.poster,
      l2Tx: bytesToHex(p.post.txHash),
      status,
      reason: reason ?? null,
      batchIndex: batch?.batchIndex ?? null,
      batchStatus: batch?.status ?? null,
      sameL1Tx: Boolean(sealed.txHash && tx?.txHash && sealed.txHash === tx.txHash),
      l1Tx: sealed.txHash ?? null,
      determinedHeight: Number(sealed.height ?? 0) || null,
    });
  }
  for (const u of pairing.unbound) {
    rows.push({
      seq: entries[u.i]?.seq,
      status: "unbound",
      reason: u.reason,
      poster: u.poster,
      batchIndex: null,
      batchStatus: null,
      sameL1Tx: false,
      l1Tx: entries[u.i]?.txHash ?? null,
    });
  }
  rows.sort((a, b) => Number(b.seq) - Number(a.seq));
  const counts = { determined: 0, settled: 0, disputed: 0, unbound: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return { rows, counts };
}
