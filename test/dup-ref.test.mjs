// Duplicate ISO 11649 creditor references (#74). The auditor flags a repeated RF, and ignores
// a free-text reference that happens to be typed twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicateRefs } from "../src/dup-ref.mjs";

test("duplicateRefs: the same normalised RF twice is one finding; a free-text ref is not", () => {
  // RF18539007547034 and RF02INV26 are valid (compliance.test.mjs). Spacing and case collapse
  // to one electronic form. Seqs stay in the order the rows were scanned, not sorted.
  const rows = [
    { seq: 10, ref: "RF18 5390 0754 7034" },
    { seq: 2, ref: "rf18539007547034" },
    { seq: 99, ref: "INV-2026-0042" },
    { seq: 100, ref: "INV-2026-0042" },
    { seq: 7, ref: "RF18\t5390\n07547034" },
    { seq: 3, ref: "RF18539007547035" }, // last body digit changed: checksum fails
    { seq: 8, ref: "RF18539007547035" },
    { seq: 1, ref: "rf02 inv26" },
    { seq: 4, ref: "RF02INV26" },
    { seq: 50, ref: "RF73INV20260042" }, // valid, but only once
    { seq: 60, ref: "RF99INV26" }, // mod 97 holds; check digits 99 are refused
    { seq: 61, ref: "rf99 inv26" },
    { seq: 70, ref: "RF18-5390-0754-7034" }, // hyphen is not in the RF alphabet
    { seq: 71, ref: "RF18-5390-0754-7034" },
    { seq: 80, ref: "RFQ-2026-7" }, // "RF" not followed by two digits
    { seq: 81, ref: "RFQ-2026-7" },
  ];
  assert.deepEqual(duplicateRefs(rows), [
    { ref: "RF02INV26", seqs: [1, 4] },
    { ref: "RF18539007547034", seqs: [10, 2, 7] },
  ]);
});

test("duplicateRefs: no repeated valid RF means no finding", () => {
  assert.deepEqual(duplicateRefs([]), []);
  assert.deepEqual(duplicateRefs([
    { seq: 1, ref: "RF18539007547034" },
    { seq: 2, ref: "paid twice" },
    { seq: 3, ref: "paid twice" },
  ]), []);
});
