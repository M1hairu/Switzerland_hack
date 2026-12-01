import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { challengeDecision, attemptChallenge } from "../src/challenge.mjs";

process.env.BERGWACHT_DIR = mkdtempSync(path.join(tmpdir(), "bw-challenge-"));
const { Replayer } = await import("../src/watchtower.mjs");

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

// --- through the Replayer: a failed challenge is retried on the next sync (#1 item 2)
const wrong = { batchIndex: 5, submittedAt: 100, status: "submitted", inboxStart: 0, inboxEnd: 2 };
class Fake extends Replayer {
  constructor() {
    super("challenge-test", { listBatches: async () => [wrong] });
  }
  async check() { return { valid: false, entries: [], proof: new Uint8Array(1), proofChecks: true, honestRoot: "00" }; }
}

function harness({ sendResults, chainStatus = "submitted" }) {
  const sent = [], attempts = new Map();
  const onBatch = async (b, v) => {
    await attemptChallenge({
      batch: b, verdict: v, proofOk: v.proofChecks, windowOpen: b.status === "submitted",
      lastAttempt: attempts.get(b.batchIndex),
      send: async () => { sent.push(b.batchIndex); const r = sendResults.shift(); if (r instanceof Error) throw r; },
      fetchBatch: async () => ({ status: chainStatus }),
      isRejected: (s) => s === "rejected",
      record: (a) => attempts.set(b.batchIndex, a),
    });
  };
  return { sent, onBatch };
}

test("a challenge that failed is sent again on the next sync", async () => {
  const r = new Fake();
  const { sent, onBatch } = harness({ sendResults: [new Error("out of gas"), undefined] });
  await assert.rejects(r.sync({ onBatch }), /out of gas/);
  await r.sync({ onBatch });
  assert.deepEqual(sent, [5, 5]);
  await r.sync({ onBatch });
  assert.deepEqual(sent, [5, 5], "once it went through it is reported, not sent again");
});

test("a failed challenge where the chain meanwhile rejected the batch: no error, nothing more sent", async () => {
  const r = new Fake();
  const { sent, onBatch } = harness({ sendResults: [new Error("already challenged")], chainStatus: "rejected" });
  await r.sync({ onBatch });
  await r.sync({ onBatch });
  assert.deepEqual(sent, [5]);
});
