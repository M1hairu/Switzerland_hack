import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { challengeDecision, makeChallenger } from "../src/challenge.mjs";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-challenge-"));
const { Replayer, batchKey } = await import("../src/watchtower.mjs");

const base = { batch: { batchIndex: 5, status: "submitted" }, verdict: { valid: false }, proofOk: true, windowOpen: true, alreadyRejected: false, lastAttempt: undefined };

test("fraud, proof holds locally, window open: send", () => {
  const d = challengeDecision(base);
  assert.equal(d.send, true);
});

test("our proof fails locally: not sent (it would forfeit the challenge)", () => {
  const d = challengeDecision({ ...base, proofOk: false });
  assert.equal(d.send, false);
  assert.match(d.reason, /proof/);
});

test("window closed: not sent", () => {
  const d = challengeDecision({ ...base, windowOpen: false });
  assert.equal(d.send, false);
  assert.match(d.reason, /window/);
});

test("already rejected by the chain: nothing sent", () => {
  const d = challengeDecision({ ...base, alreadyRejected: true });
  assert.equal(d.send, false);
  assert.match(d.reason, /rejected/);
});

test("an honest batch is never challenged, even with a good proof flag", () => {
  assert.equal(challengeDecision({ ...base, verdict: { valid: true } }).send, false);
  assert.equal(challengeDecision({ ...base, verdict: undefined }).send, false);
  assert.equal(challengeDecision({ ...base, verdict: {} }).send, false, "no verdict either way");
});

test("a failed earlier attempt does not block a retry", () => {
  const d = challengeDecision({ ...base, lastAttempt: { failed: true, error: "sequence mismatch" } });
  assert.equal(d.send, true);
  assert.match(d.reason, /retry/);
});

test("a failed attempt does not override the gates", () => {
  const last = { failed: true };
  assert.equal(challengeDecision({ ...base, lastAttempt: last, proofOk: false }).send, false);
  assert.equal(challengeDecision({ ...base, lastAttempt: last, windowOpen: false }).send, false);
  assert.equal(challengeDecision({ ...base, lastAttempt: last, alreadyRejected: true }).send, false);
});

// --- through the Replayer (#1 item 2): a failed challenge is retried, and never stops the sync
const b5 = { batchIndex: 5, submittedAt: 100, status: "submitted", inboxStart: 0, inboxEnd: 2 };
const b6 = { batchIndex: 6, submittedAt: 101, status: "submitted", inboxStart: 2, inboxEnd: 4 };
class Fake extends Replayer {
  constructor(listed) {
    super("challenge-test-" + Math.random(), { listBatches: async () => listed.map((b) => ({ ...b })) });
  }
  async check() { return { valid: false, entries: [], proof: new Uint8Array(1), proofChecks: true, honestRoot: "00" }; }
}

function harness({ failing = new Set([5]), chain = {} }) {
  const sent = [], results = [];
  const ch = makeChallenger({
    send: async (b) => { sent.push(b.batchIndex); if (failing.has(b.batchIndex)) throw new Error(`gas for ${b.batchIndex}`); },
    fetchBatch: async (i) => chain[i] ?? { batchIndex: i, status: "submitted" },
    isRejected: (s) => s === "rejected", isFinal: (s) => s === "finalized", keyOf: batchKey,
    onResult: (b, r) => results.push([b.batchIndex, r.kind]),
  });
  return { sent, results, ch, failing, chain };
}

test("a challenge that keeps failing on batch 5 does not stop batch 6 from being challenged in the same sync", async () => {
  const r = new Fake([b5, b6]);
  const { sent, ch } = harness({});
  await r.sync({ onBatch: ch.handle });
  assert.deepEqual(sent, [5, 6]);
});

test("the failed challenge is retried after the sync while its window is open", async () => {
  const r = new Fake([b5, b6]);
  const { sent, ch, failing } = harness({});
  await r.sync({ onBatch: ch.handle });
  await ch.retry(r.verdicts);
  assert.deepEqual(sent, [5, 6, 5]);
  failing.clear();
  await ch.retry(r.verdicts);
  assert.deepEqual(sent, [5, 6, 5, 5]);
  await ch.retry(r.verdicts);
  assert.deepEqual(sent, [5, 6, 5, 5], "once it went through, no more");
});

test("the retry stops when the chain rejected the batch meanwhile, with no error", async () => {
  const r = new Fake([b5]);
  const { sent, ch, chain, results } = harness({});
  await r.sync({ onBatch: ch.handle });
  chain[5] = { batchIndex: 5, status: "rejected" };
  await ch.retry(r.verdicts);
  await ch.retry(r.verdicts);
  assert.deepEqual(sent, [5]);
  assert.ok(results.some(([i, k]) => i === 5 && k === "byOther"));
});

test("the retry stops when the window closed", async () => {
  const r = new Fake([b5]);
  const { sent, ch, chain } = harness({});
  await r.sync({ onBatch: ch.handle });
  chain[5] = { batchIndex: 5, status: "finalized" };
  await ch.retry(r.verdicts);
  await ch.retry(r.verdicts);
  assert.deepEqual(sent, [5]);
});

test("a failure is reported once, not on every retry", async () => {
  const r = new Fake([b5]);
  const { ch, results } = harness({});
  await r.sync({ onBatch: ch.handle });
  await ch.retry(r.verdicts);
  await ch.retry(r.verdicts);
  assert.equal(results.filter(([, k]) => k === "failed").length, 1);
});

test("a retry that goes through is reported as sent", async () => {
  const r = new Fake([b5]);
  const { ch, results, failing } = harness({});
  await r.sync({ onBatch: ch.handle });
  failing.clear();
  await ch.retry(r.verdicts);
  assert.deepEqual(results.at(-1), [5, "sent"]);
});

test("retry: a batch whose report throws does not stop the retry of the next one", async () => {
  const sends = [];
  const fraud = { valid: false, proofChecks: true };
  const results = [];
  const mk = (i) => ({ batchIndex: i, status: "submitted" });
  const c = makeChallenger({
    send: async (b) => { if (!sends.includes(`fail${b.batchIndex}`)) { sends.push(`fail${b.batchIndex}`); throw new Error("rpc down"); } sends.push(`ok${b.batchIndex}`); },
    fetchBatch: async (i) => mk(i),
    isRejected: () => false, isFinal: () => false, keyOf: (b) => `k${b.batchIndex}`,
    onResult: async (b, r) => { results.push(`${b.batchIndex}:${r.kind}`); if (r.kind === "sent" && b.batchIndex === 1) throw new Error("log write failed"); },
  });
  await c.handle(mk(1), fraud);
  await c.handle(mk(2), fraud);
  assert.deepEqual(c.pending(), ["k1", "k2"]);
  await c.retry(new Map([["k1", fraud], ["k2", fraud]]));
  assert.ok(sends.includes("ok2"), "batch 2 was retried although reporting batch 1 threw");
});
