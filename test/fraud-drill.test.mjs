import { test } from "node:test";
import assert from "node:assert/strict";
import { forgeRoot, applyLieToBatchInput, runOfflineFraudDrill, LIE_SHAPES } from "../src/fraud-drill.mjs";
import { bytesToHex, hexToBytes } from "@qorechain/rdk";

test("forgeRoot flips last byte of hex or bytes", () => {
  const hex = "11".repeat(32);
  const a = forgeRoot(hex);
  assert.equal(a.length, 32);
  assert.notEqual(bytesToHex(a), hex.toLowerCase());
  const b = forgeRoot(hexToBytes(hex));
  assert.deepEqual(a, b);
});

test("applyLieToBatchInput supports both lie shapes", () => {
  const aa = "aa".repeat(32);
  const bb = "bb".repeat(32);
  const input = { stateRoot: aa, withdrawalsRoot: bb, batchIndex: 1 };
  const s = applyLieToBatchInput(input, "stateRoot");
  assert.notEqual(bytesToHex(s.stateRoot), aa);
  assert.equal(bytesToHex(s.withdrawalsRoot), bb);
  const w = applyLieToBatchInput(input, "withdrawalsRoot");
  assert.equal(bytesToHex(w.stateRoot), aa);
  assert.notEqual(bytesToHex(w.withdrawalsRoot), bb);
  assert.ok(LIE_SHAPES.stateRoot && LIE_SHAPES.withdrawalsRoot);
});

test("offline fraud drill detects stateRoot and withdrawalsRoot lies", () => {
  const drill = runOfflineFraudDrill();
  assert.equal(drill.type, "bergwacht-fraud-drill");
  assert.equal(drill.cases.length, 2);
  assert.ok(drill.proofLen > 0);
  assert.ok(drill.withdrawals >= 1);
  for (const c of drill.cases) {
    assert.equal(c.proofChecks, true);
    assert.equal(c.wouldChallenge, true);
    assert.notEqual(c.claimed.stateRoot + c.claimed.withdrawalsRoot, c.honest.stateRoot + c.honest.withdrawalsRoot);
  }
});
