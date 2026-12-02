// Streaming replay for the keyless observer (#296). Read-only: no wallet, no transaction path.
//
// Inbox entries are fed in as they are committed. When a batch_submitted event arrives, the
// observer fetches that one batch, verifies the entries it consumed against the chain's inbox
// accumulator, replays them from a verified parent (the checkpoint) and compares the state AND
// withdrawals roots, without listing every batch. Anything unexpected returns "fallback": the
// caller then runs the canonical RPC replay and reseeds us from its verified state. Data that
// cannot be verified yields "indeterminate". A match or mismatch is only ever emitted for a
// range that passed the accumulator check on a checkpoint that is itself verified.

import { bytesToHex, withdrawalsRootMatches } from "@qorechain/rdk";
import { checkedRange } from "./inbox-read.mjs";
import { replayDetailed } from "./replay.mjs";

/**
 * Where the stream starts: the last batch this sync found valid; else the saved final checkpoint
 * (a restart with nothing new to judge); else genesis. `inboxEnd` always belongs to the same state.
 */
export function pickCheckpoint({ batches = [], verdicts, tip, final = {}, keyOf, isRejected }) {
  const good = batches.filter((b) => !isRejected(b.status) && verdicts.get(keyOf(b))?.valid);
  const last = good[good.length - 1];
  if (last) return { batchIndex: last.batchIndex, height: last.submittedAt, inboxEnd: tip.inboxEnd };
  if (final.batchIndex !== undefined) return { batchIndex: final.batchIndex, height: final.lastSubmittedAt, inboxEnd: final.inboxEnd };
  return { batchIndex: -1, height: 0, inboxEnd: tip.inboxEnd };
}

/**
 * @param {{ rest: object, chainId: string, rollupId: string,
 *   checkpoint: { batchIndex: number, height: number, inboxEnd: number, ledger: object, links: Map<string,string> } }} o
 *   checkpoint: the state after the last batch a canonical (or already stream-verified) replay accepted;
 *   `height` is that batch's submittedAt, `batchIndex` -1 before the first batch.
 */
export function createStreamObserver({ rest, chainId, rollupId, checkpoint }) {
  const env = { chainId, rollupId };
  let calls = 0;
  const counted = new Proxy(rest, { get: (t, k) => (typeof t[k] === "function" ? (...a) => { calls++; return t[k](...a); } : t[k]) });
  const same = (a, b) => a.poster === b.poster && a.height === b.height && a.payload.length === b.payload.length && a.payload.every((x, i) => x === b.payload[i]);
  const o = {
    checkpoint,
    bySeq: new Map(),
    dirty: null,
    seen: new Set(),

    /** Feed committed inbox entries. A repeated or conflicting sequence number marks the stream unusable. */
    ingest(entries) {
      for (const e of entries) {
        if (e.seq <= o.checkpoint.inboxEnd) continue; // already consumed by a verified batch
        const have = o.bySeq.get(e.seq);
        if (have) { if (!same(have, e)) o.dirty = `conflicting entry ${e.seq}`; } // an identical repeat is harmless
        else o.bySeq.set(e.seq, e);
      }
    },

    /** Restart from a state the canonical replay verified; the stream starts clean. */
    reseed(cp) {
      o.checkpoint = cp; o.bySeq = new Map(); o.dirty = null; o.seen = new Set();
    },

    async onBatchEvent(ev, { priorCalls = 0 } = {}) {
      calls = priorCalls;
      const out = (r) => ({ ...r, rpcCalls: calls });
      const cp = o.checkpoint;
      const key = `${ev.batchIndex}@${ev.height}`;
      if (o.dirty) return out({ kind: "fallback", reason: `stream unusable: ${o.dirty}` });
      if (o.seen.has(key) || ev.height <= cp.height) return out({ kind: "fallback", reason: `duplicate or stale event ${key}` });
      if (ev.batchIndex !== cp.batchIndex + 1) return out({ kind: "fallback", reason: `skipped or reused batch index (event ${ev.batchIndex}, expected ${cp.batchIndex + 1})` });
      o.seen.add(key);
      let b;
      try { b = await counted.getBatch(rollupId, ev.batchIndex); } catch (e) { return out({ kind: "indeterminate", reason: `batch unavailable: ${e.message}` }); }
      if (!b || b.batchIndex !== ev.batchIndex || b.submittedAt !== ev.height) return out({ kind: "fallback", reason: "reused index or height differs from the event" });
      if (b.status && /reject/i.test(b.status)) return out({ kind: "fallback", reason: "batch already rejected" });
      if (b.inboxStart !== cp.inboxEnd) return out({ kind: "fallback", reason: `batch starts at ${b.inboxStart}, checkpoint ends at ${cp.inboxEnd}` });
      for (let s = b.inboxStart + 1; s <= b.inboxEnd; s++) {
        if (!o.bySeq.has(s)) return out({ kind: "fallback", reason: `incomplete stream: entry ${s} missing` });
      }
      let entries;
      try {
        entries = await checkedRange({ rest: counted, chainId, rollupId, from: b.inboxStart, to: b.inboxEnd, bySeq: o.bySeq });
      } catch (e) { return out({ kind: "indeterminate", reason: `entries not verified: ${e.message}` }); }
      const ledger = cp.ledger.clone(), links = new Map(cp.links);
      const r = replayDetailed(env, ledger, entries, links);
      const stateOk = bytesToHex(r.stateRoot) === b.stateRoot.toLowerCase();
      const withdrawalsOk = withdrawalsRootMatches(b.withdrawalsRoot, r.withdrawalsRoot, Boolean(b.withdrawalsRootReduced));
      if (!(stateOk && withdrawalsOk)) return out({ kind: "mismatch", stateOk, withdrawalsOk, honestRoot: bytesToHex(r.stateRoot), batch: b });
      o.checkpoint = { batchIndex: b.batchIndex, height: b.submittedAt, inboxEnd: b.inboxEnd, ledger, links };
      for (const s of [...o.bySeq.keys()]) if (s <= b.inboxEnd) o.bySeq.delete(s);
      return out({ kind: "match", batch: b, entries: entries.length });
    },
  };
  return o;
}
