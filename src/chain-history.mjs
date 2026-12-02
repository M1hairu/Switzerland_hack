// A rollup's batch history as the chain's transaction events tell it: every submission (who
// submitted, whether the root was anchored, which inbox range) and every rejection
// (`rdk_fraud_upheld`: which batch, which challenger, how many blocks after submission).
//
// Needed because the chain reuses a rejected batch's index for the resubmission: once batch 1 is
// resubmitted, `getBatch(1)` returns the new record and the rejected one can no longer be read
// (see allBatches in watchtower.mjs). The events keep both.

import { isFinal, isRejected } from "./lifecycle.mjs";

const attr = (ev, key) => ev.attributes?.find((a) => a.key === key)?.value;
const b64hex = (s) => (s ? Buffer.from(s, "base64").toString("hex") : null);
// The tx's messages with authz MsgExec unwrapped (#217: the drill's wrong root rides in a MsgExec).
const flatMessages = (msgs) => msgs.flatMap((m) => (m["@type"] === "/cosmos.authz.v1beta1.MsgExec" ? flatMessages(m.msgs ?? []) : [m]));

/**
 * One row per `batch_submitted` event of `rollupId`, in chain order.
 * `anchored`: the same tx carries a `state_anchored` event for this layer, index and height
 * (an ML-DSA-87 multilayer anchor). A non-creator's submission has none (THREAT_MODEL T18).
 */
export function parseSubmissions(txs, rollupId) {
  const out = [];
  for (const tx of txs) {
    const height = Number(tx.height);
    const events = tx.events ?? [];
    for (const ev of events) {
      if (ev.type !== "batch_submitted" || attr(ev, "rollup_id") !== rollupId) continue;
      const index = Number(attr(ev, "batch_index"));
      const msg = flatMessages(tx.tx?.body?.messages ?? []).find((m) => m["@type"] !== "/qorechain.rdk.v1.MsgChallengeBatch" && m.rollup_id === rollupId && Number(m.batch_index) === index) ?? {};
      const consumed = events.find((e) => e.type === "rdk_inbox_consumed" && attr(e, "rollup_id") === rollupId && Number(attr(e, "batch_index")) === index);
      const anchored = events.some((e) => e.type === "state_anchored" && attr(e, "layer_id") === rollupId
        && Number(attr(e, "layer_height")) === index && Number(attr(e, "main_chain_height")) === height);
      out.push({
        index, submittedAt: height, sequencer: msg.sequencer ?? null, anchored,
        stateRoot: b64hex(msg.state_root), posts: msg.tx_count === undefined ? null : Number(msg.tx_count),
        inboxStart: consumed ? Number(attr(consumed, "inbox_start")) : null, inboxEnd: consumed ? Number(attr(consumed, "inbox_end")) : null,
        hash: tx.txhash ?? null, time: tx.timestamp ?? null,
      });
    }
  }
  return out.sort((a, b) => a.submittedAt - b.submittedAt);
}

/**
 * One row per `rdk_fraud_upheld` event of `rollupId`. The rejected submission is the latest one of
 * that index at or before the event's height (a later resubmission reuses the index). Without one,
 * `submittedAt` and `blocksAfter` are null: no distance is made up.
 */
export function parseRejections(txs, submissions, rollupId) {
  const out = [];
  for (const tx of txs) {
    const height = Number(tx.height);
    for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_fraud_upheld" || attr(ev, "rollup_id") !== rollupId) continue;
      const index = Number(attr(ev, "batch_index"));
      const sub = submissions.filter((s) => s.index === index && s.submittedAt <= height).at(-1);
      out.push({
        index, height, submittedAt: sub?.submittedAt ?? null, blocksAfter: sub ? height - sub.submittedAt : null,
        challenger: attr(ev, "challenger") ?? null, submitter: attr(ev, "submitter") ?? sub?.sequencer ?? null,
        slashed: attr(ev, "slashed") ?? null, reward: attr(ev, "challenger_reward") ?? null, burned: attr(ev, "burned") ?? null,
        secondsAfter: sub?.time && tx.timestamp ? Math.round((Date.parse(tx.timestamp) - Date.parse(sub.time)) / 1000) : null,
        hash: tx.txhash ?? null, time: tx.timestamp ?? null,
        stateRoot: sub?.stateRoot ?? null, posts: sub?.posts ?? null, inboxStart: sub?.inboxStart ?? null, inboxEnd: sub?.inboxEnd ?? null,
      });
    }
  }
  return out.sort((a, b) => a.height - b.height);
}

/** Read both from the chain. `rest` needs `searchTxs(query)`. */
export async function batchHistory(rest, rollupId) {
  const [subTxs, fraudTxs] = await Promise.all([
    rest.searchTxs(`batch_submitted.rollup_id='${rollupId}'`),
    rest.searchTxs(`rdk_fraud_upheld.rollup_id='${rollupId}'`),
  ]);
  const submissions = parseSubmissions(subTxs, rollupId);
  return { submissions, rejections: parseRejections(fraudTxs, submissions, rollupId) };
}

/** Final / pending / rejected over table rows that each carry a chain status. */
export function batchCounts(rows) {
  let final = 0, pending = 0, rejected = 0;
  for (const r of rows) {
    if (isRejected(r.status)) rejected++;
    else if (isFinal(r.status)) final++;
    else pending++;
  }
  return { final, pending, rejected };
}

/**
 * `batchHistory` memoised by a signature the caller derives from state it has already fetched (the
 * batch listing and the inbox's consumed sequence). The history only grows when a batch is
 * submitted or rejected, and either changes that signature, so an unchanged one reuses the answer.
 * A failed fetch is never kept.
 */
export function cachedHistory(rest, rollupId) {
  let sig, pending;
  return (signature) => {
    if (pending && sig === signature) return pending;
    sig = signature;
    const p = (pending = batchHistory(rest, rollupId));
    p.catch(() => { if (pending === p) { pending = null; sig = undefined; } });
    return p;
  };
}

/** What invalidates the cached history: the inbox's consumed sequence and every listed batch's index, submission height and status. */
export const historySignature = (consumedSequence, batches) =>
  `${consumedSequence}|${batches.map((b) => `${b.batchIndex}@${b.submittedAt}:${b.status}`).join(",")}`;

/**
 * One printable line per submission and per rejection, in chain order, for a keyless reader.
 * `names` labels the two accounts we know (`watcher`, `operator` addresses); any other address is
 * printed as it is on chain, never relabelled.
 */
export function historyLines({ submissions, rejections }, names = {}) {
  const who = (a) => (a && a === names.operator ? "operator" : a && a === names.watcher ? "watcher" : a ?? "unknown");
  const rows = [
    ...submissions.map((s) => ({ at: s.submittedAt, order: 0, text:
      `batch ${s.index}  block ${s.submittedAt}  ${s.time ?? "?"}  submitter ${who(s.sequencer)}  ${s.anchored ? "anchored" : "unanchored"}  inbox ${s.inboxStart ?? "?"}→${s.inboxEnd ?? "?"}  tx ${s.hash}` })),
    ...rejections.map((r) => ({ at: r.height, order: 1, text:
      `batch ${r.index} REJECTED  block ${r.height}  ${r.time ?? "?"}  ${r.blocksAfter ?? "?"} blocks / ${r.secondsAfter ?? "?"} s after submission  challenger ${who(r.challenger)}  reward ${r.reward ?? "?"}  burned ${r.burned ?? "?"}  slashed ${r.slashed ?? "?"}  tx ${r.hash}` })),
  ];
  return rows.sort((a, b) => a.at - b.at || a.order - b.order).map((r) => r.text);
}
