import { test } from "node:test";
import assert from "node:assert/strict";
import { paymentFinality } from "../src/finality.mjs";

const entries = [
  { seq: 1, height: 10, poster: "qor1a", payload: new Uint8Array([1]), txHash: "aa".repeat(32) },
  { seq: 2, height: 10, poster: "qor1a", payload: new Uint8Array([2]), txHash: "aa".repeat(32) },
  { seq: 3, height: 11, poster: "qor1b", payload: new Uint8Array([3]) },
];
const pairing = {
  pairs: [{ i: 0, post: { txHash: new Uint8Array(32) }, poster: "qor1a" }],
  unbound: [{ i: 2, poster: "qor1b", reason: "no entry after it" }],
};

test("determined when not yet in a batch", () => {
  const { rows, counts } = paymentFinality(pairing, entries, [], new Map());
  assert.equal(rows.find((r) => r.seq === 1).status, "determined");
  assert.equal(counts.determined, 1);
  assert.equal(counts.unbound, 1);
});

test("settled when covering batch is final", () => {
  const batches = [{ batchIndex: 0, status: "BATCH_STATUS_FINALIZED", inboxStart: 0, inboxEnd: 2, submittedAt: 1 }];
  const { rows } = paymentFinality(pairing, entries, batches, new Map());
  assert.equal(rows.find((r) => r.seq === 1).status, "settled");
  assert.equal(rows.find((r) => r.seq === 1).sameL1Tx, true);
});

test("disputed when covering batch was rejected", () => {
  const batches = [{ batchIndex: 0, status: "BATCH_STATUS_REJECTED", inboxStart: 0, inboxEnd: 2, submittedAt: 1 }];
  const { rows } = paymentFinality(pairing, entries, batches, new Map());
  assert.equal(rows.find((r) => r.seq === 1).status, "disputed");
});
