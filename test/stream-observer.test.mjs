import { test } from "node:test";
import assert from "node:assert/strict";
import { QledgerLedger, qledgerAccumulate, EMPTY_INBOX_ACC, bytesToHex, encodeQledgerDeposit, QLEDGER_DEPOSIT_POSTER_PREFIX } from "@qorechain/rdk";
import { replayDetailed } from "../src/replay.mjs";
import { createStreamObserver, pickCheckpoint } from "../src/stream-observer.mjs";

const CHAIN = "test-chain", ROLLUP = "stream-test";
const env = { chainId: CHAIN, rollupId: ROLLUP };
const entry = (seq, n) => ({ seq, height: 100n + BigInt(seq), poster: QLEDGER_DEPOSIT_POSTER_PREFIX + "qor1dep" + n, payload: encodeQledgerDeposit(new Uint8Array(32).fill(n), BigInt(n) * 1000n) });

// A tiny chain: posts 1..6, batches 0 = [1..3], 1 = [4..6] (index 1 may be corrupted per test).
function world({ badWithdrawals = false, badState = false } = {}) {
  const posts = [1, 2, 3, 4, 5, 6].map((s) => entry(s, s));
  const accs = [EMPTY_INBOX_ACC];
  for (let s = 1; s <= 6; s++) accs[s] = qledgerAccumulate({ chainId: CHAIN, rollupId: ROLLUP, from: BigInt(s - 1), accFrom: accs[s - 1], entries: [posts[s - 1]] });
  const ledger = new QledgerLedger(); const links = new Map();
  const batches = [];
  for (const [i, [a, b]] of [[0, 3], [3, 6]].entries()) {
    const r = replayDetailed(env, ledger, posts.slice(a, b), links);
    batches.push({ batchIndex: i, submittedAt: 200 + i * 10, status: "submitted", inboxStart: a, inboxEnd: b, stateRoot: bytesToHex(r.stateRoot), withdrawalsRoot: bytesToHex(r.withdrawalsRoot) });
  }
  if (badState) batches[1].stateRoot = "ab".repeat(32);
  if (badWithdrawals) batches[1].withdrawalsRoot = "cd".repeat(32);
  const calls = [];
  const rest = {
    getBatch: async (_r, i) => { calls.push("getBatch"); return batches[i]; },
    getPostedData: async (_r, s) => { calls.push("getPostedData"); return { inboxAcc: bytesToHex(accs[s]) }; },
    getInbox: async () => { calls.push("getInbox"); return { headSequence: 6, headAcc: bytesToHex(accs[6]) }; },
  };
  return { posts, batches, rest, calls };
}
const mk = (w, over = {}) => createStreamObserver({ rest: w.rest, chainId: CHAIN, rollupId: ROLLUP, checkpoint: { batchIndex: -1, height: 0, inboxEnd: 0, ledger: new QledgerLedger(), links: new Map() }, ...over });
const ev = (i, h) => ({ batchIndex: i, height: h });

test("honest batches match from streamed entries; RPC calls are counted and fewer than a listing scan", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3));
  const r0 = await o.onBatchEvent(ev(0, 200));
  assert.equal(r0.kind, "match");
  o.ingest(w.posts.slice(3));
  const r1 = await o.onBatchEvent(ev(1, 210));
  assert.equal(r1.kind, "match");
  assert.ok(r1.rpcCalls > 0 && r1.rpcCalls <= 4, `rpcCalls ${r1.rpcCalls}`);
  assert.equal(o.checkpoint.batchIndex, 1);
});

test("state root mismatch and withdrawals root mismatch are each reported, only after the range is verified", async () => {
  for (const [opt, field] of [[{ badState: true }, "stateOk"], [{ badWithdrawals: true }, "withdrawalsOk"]]) {
    const w = world(opt); const o = mk(w);
    o.ingest(w.posts.slice(0, 3)); assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "match");
    o.ingest(w.posts.slice(3));
    const r = await o.onBatchEvent(ev(1, 210));
    assert.equal(r.kind, "mismatch");
    assert.equal(r[field], false);
    assert.equal(o.checkpoint.batchIndex, 0, "a mismatching batch never advances the checkpoint");
  }
});

test("a dropped entry falls back (no verdict from a prefix)", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 2)); // entry 3 dropped
  const r = await o.onBatchEvent(ev(0, 200));
  assert.equal(r.kind, "fallback"); assert.match(r.reason, /missing|incomplete/);
});

test("a forged entry fails the accumulator: indeterminate, never match or mismatch", async () => {
  const w = world(); const o = mk(w);
  o.ingest([w.posts[0], w.posts[1], { ...w.posts[2], payload: encodeQledgerDeposit(new Uint8Array(32).fill(9), 1n) }]);
  const r = await o.onBatchEvent(ev(0, 200));
  assert.equal(r.kind, "indeterminate");
});

test("an RPC failure while verifying is indeterminate", async () => {
  const w = world(); w.rest.getPostedData = async () => { throw new Error("503"); };
  const o = mk(w); o.ingest(w.posts.slice(0, 3));
  assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "indeterminate");
});

test("a duplicate event falls back", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3));
  assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "match");
  const r = await o.onBatchEvent(ev(0, 200));
  assert.equal(r.kind, "fallback"); assert.match(r.reason, /duplicate|stale/);
});

test("a skipped block / batch index falls back", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts);
  const r = await o.onBatchEvent(ev(1, 210)); // batch 0 never seen
  assert.equal(r.kind, "fallback"); assert.match(r.reason, /skipped/);
});

test("a reused batch index (chain batch has another submittedAt than the event) falls back", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3));
  const r = await o.onBatchEvent(ev(0, 199));
  assert.equal(r.kind, "fallback"); assert.match(r.reason, /reused|height/);
});

test("conflicting entries mark the stream dirty: fallback until reseeded", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3)); o.ingest([{ ...w.posts[1], payload: encodeQledgerDeposit(new Uint8Array(32).fill(8), 1n) }]);
  assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "fallback");
  o.reseed({ batchIndex: -1, height: 0, inboxEnd: 0, ledger: new QledgerLedger(), links: new Map() });
  o.ingest(w.posts.slice(0, 3));
  assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "match");
});

test("a batch that does not start at the verified checkpoint falls back", async () => {
  const w = world(); const o = mk(w);
  o.reseed({ batchIndex: 0, height: 200, inboxEnd: 2, ledger: new QledgerLedger(), links: new Map() }); // checkpoint is behind batch 1's start (3)
  o.ingest(w.posts);
  const r = await o.onBatchEvent(ev(1, 210));
  assert.equal(r.kind, "fallback"); assert.match(r.reason, /checkpoint/);
});

test("an identical repeat of an ingested entry is ignored; only a conflicting one breaks the stream", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3)); o.ingest([w.posts[1]]);
  assert.equal(o.dirty, null);
  assert.equal((await o.onBatchEvent(ev(0, 200))).kind, "match");
  const o2 = mk(w);
  o2.ingest(w.posts.slice(0, 3)); o2.ingest([{ ...w.posts[1], payload: encodeQledgerDeposit(new Uint8Array(32).fill(9), 1n) }]);
  assert.match(o2.dirty, /conflicting/);
  assert.equal((await o2.onBatchEvent(ev(0, 200))).kind, "fallback");
});

test("pickCheckpoint: last valid batch; else the saved final checkpoint (restart); else genesis", () => {
  const b = (i, at) => ({ batchIndex: i, submittedAt: at, status: "submitted" });
  const valid = (x) => ({ valid: x });
  const batches = [b(4, 40), b(5, 50), b(6, 60)];
  const key = (x) => `${x.batchIndex}@${x.submittedAt}`;
  const verdicts = new Map([[key(batches[0]), valid(true)], [key(batches[1]), valid(true)], [key(batches[2]), valid(false)]]);
  const tip = { inboxEnd: 30 };
  const final = { batchIndex: 3, lastSubmittedAt: 33, inboxEnd: 20 };
  assert.deepEqual(pickCheckpoint({ batches, verdicts, tip, final, keyOf: key, isRejected: () => false }), { batchIndex: 5, height: 50, inboxEnd: 30 });
  assert.deepEqual(pickCheckpoint({ batches: [], verdicts: new Map(), tip: { inboxEnd: 20 }, final, keyOf: key, isRejected: () => false }), { batchIndex: 3, height: 33, inboxEnd: 20 });
  assert.deepEqual(pickCheckpoint({ batches: [], verdicts: new Map(), tip: { inboxEnd: 0 }, final: { inboxEnd: 0 }, keyOf: key, isRejected: () => false }), { batchIndex: -1, height: 0, inboxEnd: 0 });
});

test("priorCalls (the tx searches before the event) are counted in rpcCalls", async () => {
  const w = world(); const o = mk(w);
  o.ingest(w.posts.slice(0, 3));
  const r = await o.onBatchEvent(ev(0, 200), { priorCalls: 2 });
  assert.equal(r.rpcCalls, 2 + w.calls.length);
});
