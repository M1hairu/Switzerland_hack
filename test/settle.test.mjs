import { test } from "node:test";
import assert from "node:assert/strict";
import { assertFinal } from "../src/settle.mjs";

const B = (batchIndex, status) => ({ batchIndex, status });

test("a final batch passes", () => {
  assert.doesNotThrow(() => assertFinal(3, B(3, "BATCH_STATUS_FINALIZED")));
  assert.doesNotThrow(() => assertFinal(3, B(3, "final")));
});

test("a batch still in its challenge window is refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_SUBMITTED")), /not final/);
});

test("a rejected batch is refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_REJECTED")), /not final|rejected/);
});

test("a batch the chain does not have is refused", () => {
  assert.throws(() => assertFinal(9, null), /no batch 9/);
  assert.throws(() => assertFinal(9, undefined), /no batch 9/);
});

test("a record for another batch index is refused", () => {
  assert.throws(() => assertFinal(3, B(4, "final")), /batch 4.*3|mismatch/);
});

test("a missing status is refused", () => {
  assert.throws(() => assertFinal(3, { batchIndex: 3 }), /not final/);
});

test("a status that names both rejection and finality is still refused", () => {
  assert.throws(() => assertFinal(3, B(3, "BATCH_STATUS_REJECTED_FINAL")), /not final/);
});

// Live strings, as the testnet sends them (GET /qorechain/rdk/v1/batch/bergwacht-1/{0,1}, checked in review of PR #28).
test("live statuses: 'finalized' passes, 'submitted' is refused", () => {
  assert.doesNotThrow(() => assertFinal(0, B(0, "finalized")));
  assert.throws(() => assertFinal(1, B(1, "submitted")), /not final/);
});
