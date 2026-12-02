import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteFastExit, openExposure, assertLpCanPay } from "../src/fastexit.mjs";

test("quote accepts under the exposure cap", () => {
  const q = quoteFastExit({ amountUqor: 1_000_000n, feeBps: 50, lpPaid: {}, maxExposureUqor: 5_000_000n });
  assert.equal(q.ok, true);
  assert.equal(q.payUqor, String(995_000n));
});

test("T15: quote refuses when exposure would exceed the cap", () => {
  // 4.5 QOR open + ~1 QOR pay > 5 QOR cap
  const q = quoteFastExit({
    amountUqor: 1_000_000n,
    feeBps: 50,
    lpPaid: { a: { paid: "4500000" } },
    maxExposureUqor: 5_000_000n,
  });
  assert.equal(q.ok, false);
  assert.match(q.reasons[0], /exposure/);
});

test("quote refuses a pinned ML-KEM mismatch", () => {
  const q = quoteFastExit({
    amountUqor: 100_000n,
    lpPaid: {},
    maxExposureUqor: 5_000_000n,
    lpKemFpOnChain: "aa".repeat(16),
    lpKemFpPinned: "bb".repeat(16),
  });
  assert.equal(q.ok, false);
  assert.match(q.reasons.join(" "), /fingerprint/);
});

test("openExposure ignores collected fronts", () => {
  assert.equal(openExposure({ a: { paid: "100", collected: true }, b: { paid: "50" } }), 50n);
});

test("assertLpCanPay throws on a refused quote", () => {
  assert.throws(() => assertLpCanPay({ ok: false, reasons: ["cap"] }), /refuses/);
});
