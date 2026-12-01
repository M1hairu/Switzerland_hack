import { test } from "node:test";
import assert from "node:assert/strict";
import { invoiceConflicts } from "../src/conflicts.mjs";
import { makeMismatchAlert, formatMismatchAlert } from "../src/mismatch.mjs";
import { withValidityAxis } from "../src/receipt.mjs";

test("invoiceConflicts flags reused ref", () => {
  const pairing = { pairs: [{ i: 0, poster: "ana" }, { i: 1, poster: "ana" }] };
  const bodies = [{ ref: "INV-1", payer: "ana" }, { ref: "INV-1", payer: "ana" }];
  const c = invoiceConflicts(pairing, (p) => bodies[p.i], [{ seq: 10 }, { seq: 11 }]);
  assert.equal(c.length, 1);
  assert.equal(c[0].code, "ref-reuse");
  assert.equal(c[0].firstSeq, 10);
});

test("mismatch alert + validity axis scary cell", () => {
  const a = makeMismatchAlert({ chainId: "qorechain-diana", rollupId: "bergwacht-1", batchIndex: 3, field: "stateRoot", claimed: "aa", honest: "bb", firstBadSeq: 9 });
  assert.match(formatMismatchAlert(a), /stateRoot/);
  const stamp = withValidityAxis({ settlement: "BATCH_STATUS_FINALIZED", validity: "mismatch" });
  assert.equal(stamp.scary, true);
  assert.equal(stamp.settlement, "final");
});
