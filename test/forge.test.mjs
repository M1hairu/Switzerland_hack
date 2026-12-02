import { test } from "node:test";
import assert from "node:assert/strict";
import { FORGERIES, runForgeMatrix } from "../src/forge.mjs";

test("T4: forge matrix flips every listed field", () => {
  const receipt = {
    type: "settlement-receipt",
    chainId: "qorechain-diana",
    rollupId: "setoff-1",
    batchIndex: 142,
    stateRoot: "aa".repeat(32),
    signature: "bb".repeat(64),
  };
  const rows = runForgeMatrix(receipt);
  assert.equal(rows.length, FORGERIES.length);
  for (const r of rows) {
    assert.equal(r.changed, true, r.id);
    assert.ok(r.expectFail);
  }
});
