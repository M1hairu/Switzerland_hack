import { test } from "node:test";
import assert from "node:assert/strict";
import { withValidityAxis } from "../src/receipt.mjs";

test("dual-axis scary cell is final ∧ mismatch", () => {
  assert.equal(withValidityAxis({ settlement: "BATCH_STATUS_FINALIZED", validity: "mismatch" }).scary, true);
  assert.equal(withValidityAxis({ settlement: "final", validity: "reexec_ok" }).scary, false);
  assert.equal(withValidityAxis({ settlement: "pending", validity: "mismatch" }).scary, false);
});

test("batchPrunedReason is exported for retention gate", async () => {
  const { batchPrunedReason } = await import("../src/receipt.mjs");
  assert.equal(typeof batchPrunedReason, "function");
});
