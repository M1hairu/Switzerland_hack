import { test } from "node:test";
import assert from "node:assert/strict";
import { anonymizeBoardRows, boardBrandHits } from "../src/peer-anon.mjs";

test("anonymizeBoardRows keeps setoff-1 and renumbers peers", () => {
  const rows = anonymizeBoardRows([
    { rollup: "setoff-1", verified: 1 },
    { rollup: "brand-alpha", verified: 2 },
    { rollup: "other-peer", note: "x" },
  ]);
  assert.equal(rows[0].rollup, "setoff-1");
  assert.equal(rows[1].rollup, "net-01");
  assert.equal(rows[2].rollup, "net-02");
  assert.equal(boardBrandHits(rows).length, 0);
  assert.ok(boardBrandHits([{ rollup: "vigil-pay-1" }]).length);
});
