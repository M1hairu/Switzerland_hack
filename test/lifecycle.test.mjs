import { test } from "node:test";
import assert from "node:assert/strict";
import { paymentStage } from "../src/lifecycle.mjs";

// Batch b consumed inbox posts inboxStart+1 .. inboxEnd (inbox 0→10 = posts #1..#10).
const B = (batchIndex, inboxStart, inboxEnd, status, submittedAt) => ({ batchIndex, inboxStart, inboxEnd, status, submittedAt });

test("posted: no batch has consumed the post yet", () => {
  assert.deepEqual(paymentStage({ seq: 11, batches: [B(0, 0, 10, "final", 100)] }), { stage: "posted", rejected: [] });
});

test("range edges: inboxStart is outside the batch, inboxEnd is inside", () => {
  const batches = [B(0, 0, 10, "submitted", 100), B(1, 10, 14, "final", 200)];
  assert.equal(paymentStage({ seq: 10, batches }).stage, "in batch");
  assert.equal(paymentStage({ seq: 10, batches }).batch, 0);
  assert.equal(paymentStage({ seq: 11, batches }).batch, 1);
  assert.equal(paymentStage({ seq: 14, batches }).batch, 1);
  assert.equal(paymentStage({ seq: 1, batches }).batch, 0);
  assert.equal(paymentStage({ seq: 10, batches: [B(1, 10, 14, "final", 200)] }).stage, "posted", "post #inboxStart belongs to the previous batch");
});

test("in batch while the challenge window is open, final after it", () => {
  assert.deepEqual(paymentStage({ seq: 5, batches: [B(0, 0, 10, "submitted", 100)] }), { stage: "in batch", batch: 0, rejected: [] });
  assert.deepEqual(paymentStage({ seq: 5, batches: [B(0, 0, 10, "BATCH_STATUS_FINALIZED", 100)] }), { stage: "final", batch: 0, rejected: [] });
});

test("a rejected batch does not settle the post: it waits for the next batch", () => {
  assert.deepEqual(paymentStage({ seq: 12, batches: [B(0, 0, 10, "final", 100), B(1, 10, 14, "rejected", 200)] }),
    { stage: "posted", rejected: [1] });
});

test("re-included after a rejection (the chain reuses the index): the later batch counts", () => {
  const batches = [B(1, 10, 14, "rejected", 200), B(1, 10, 14, "submitted", 300)];
  assert.deepEqual(paymentStage({ seq: 12, batches }), { stage: "in batch", batch: 1, rejected: [1] });
});

test("withdrawn only when the batch is final and the chain executed that withdrawal index", () => {
  const fin = [B(0, 0, 10, "final", 100)];
  assert.equal(paymentStage({ seq: 8, batches: fin, withdrawal: 0, withdrawn: new Set(["0"]) }).stage, "withdrawn");
  assert.equal(paymentStage({ seq: 8, batches: fin, withdrawal: 1, withdrawn: new Set(["0"]) }).stage, "final");
  assert.equal(paymentStage({ seq: 8, batches: fin, withdrawn: new Set(["0"]) }).stage, "final", "a transfer is never 'withdrawn'");
  assert.equal(paymentStage({ seq: 8, batches: [B(0, 0, 10, "submitted", 100)], withdrawal: 0, withdrawn: new Set(["0"]) }).stage, "in batch");
});
